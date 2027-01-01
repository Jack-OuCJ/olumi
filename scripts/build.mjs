import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { builtins, dirtyCheckout, engine, git, lock, prepare, product, requireIntegration, root, state, withPrepareLock } from './engine.mjs'
import { checkOutput, checkWorkspace, inspectArtifacts, isMac, macArtifact, needsDesktop, packageCache, productDigest, quarantineArtifacts, quarantinePlugin, retainPackage, stagedApp, StaleArtifact, trace } from './artifacts.mjs'
import { readReleaseFile, receiptDigest, releaseLocation, trustedRelease } from './release.mjs'
import { home, item, keychain, pin, security } from './release-keychain.mjs'
import { compileDelta } from './compile-delta.mjs'
import { fingerprint, nativeToolchain, planBuild, restorePackages, seedRuntimeDownloads, takePreviousBuild } from './incremental.mjs'
import { seedElectron } from './electron-cache.mjs'
import { downloadEnvironment, packagingDownloads } from './downloads.mjs'
import { uiAssets, verifyUiAssets } from './ui-assets.mjs'

const commands = ['build', 'web', 'desktop', 'mac', 'mac-development', 'verify', 'dev']
const regressions = [
  ...builtins.map(id => `packages/client/olumi-${id}/tests/`),
  ...['ui-workspace', 'ui-settings-models', 'ui-settings-subagent', 'ui-model-selection', 'input-trigger', 'ui-input-trigger', 'ui-open-in-app']
    .map(name => `packages/client/${name}/tests/`),
  'packages/client/ui-layout/tests/app-frame.client.spec.tsx',
  'packages/client/ui-sidebar/tests/sidebar-root.client.spec.tsx',
  'packages/client/ui-sidebar-right/tests/seat.client.spec.tsx',
  'packages/client/ui-skill/tests/browser-plugin.client.spec.ts',
  'packages/client/ui-chat/tests/chat-scroll.client.spec.tsx',
  'packages/client/ui-chat/tests/chat-view.client.spec.tsx',
  'packages/client/ui-conversation/tests/input-scenarios.client.spec.tsx',
  'packages/client/ui-conversation/tests/input-bar.client.spec.tsx',
  'packages/client/ui-conversation/tests/line-breaks.client.spec.ts',
  'packages/api/session-controller/tests/session-cold.host.spec.ts',
  'packages/api/session-controller/tests/remote-access.host.spec.ts',
  'packages/api/workspace-controller/tests/workspace-controller.host.spec.ts',
  'packages/session/session-persistence-jsonl/tests/catalog-migration.spec.ts',
  'packages/subagent/subagent/tests/working-directory.spec.ts',
  'packages/subagent/tool-subagent/tests/role-selection.spec.ts',
  'packages/core/agent-loop/tests/resume.spec.ts',
  'packages/subagent/subagent/tests/activation-policy.spec.ts',
  'packages/subagent/subagent/tests/continuation-presets.spec.ts',
  'packages/shell/shell-env/tests/shell-env.spec.ts',
  'packages/boot/plugin-manager/tests/manager.spec.ts',
  'packages/boot/plugin-manager/tests/package-reload.spec.ts',
  'packages/jobs/jobs/tests/archive-admission.spec.ts',
  'packages/llm/llm-pi-ai/tests/codex-speed.spec.ts',
  'packages/compaction/compaction-basic/tests/compaction-basic.spec.ts',
  'apps/desktop/tests/installer-packaging.spec.ts',
]

function splitSource(tree) {
  const split = process.env.OLUMI_DSH_SPLIT
  if (split === undefined) return {}
  const cwd = process.env.OLUMI_DSH_SOURCE
  if (!cwd || !/^[a-f0-9]{40}$/.test(split) || realpathSync(cwd) !== cwd) {
    throw Error('Expected the split checkout root in OLUMI_DSH_SOURCE and a full commit in OLUMI_DSH_SPLIT')
  }
  const run = args => git(args, { cwd }).trim()
  if (run(['rev-parse', '--show-toplevel', 'HEAD']) !== [cwd, split].join('\n') || dirtyCheckout(run) ||
      (tree !== undefined && run(['rev-parse', 'HEAD^{tree}']) !== tree)) {
    throw Error('Expected a clean split checkout at the requested commit matching the assembled product tree')
  }
  return { split }
}

function assetInput(stage) {
  const directory = process.env.OLUMI_UI_ASSETS_DIR
  if (directory !== undefined && !builtins.includes('ui')) throw Error('No mapped UI plugin for mascot assets')
  return uiAssets(root, directory, stage)
}

function productSource(assets, tree) {
  const sha256 = productDigest(root)
  const paired = { ...splitSource(tree), uiAssets: assets.id }
  if (!existsSync(join(root, '.git'))) return { kind: 'snapshot', sha256, ...paired }
  const run = args => git(args, { cwd: root }).trim()
  const commit = run(['rev-parse', '--verify', 'HEAD'])
  return { kind: dirtyCheckout(run) ? 'development' : 'clean', commit, sha256, ...paired }
}

function inspect(command, record, source, pnpm, env, { priorCache, store = priorCache?.store } = {}) {
  const integration = requireIntegration(record.commit, record.tree, command === 'mac' ? source.commit : undefined)
  const assets = assetInput()
  if (!commands.includes(command) || !isDeepStrictEqual(source, productSource(assets, record.tree))) throw Error('Build inputs changed')
  // The fingerprint checks output paths before any inspector can follow a link.
  const cache = fingerprint(command, undefined, store)
  if (priorCache && !isDeepStrictEqual(priorCache, cache)) return
  const artifacts = inspectArtifacts(command, record.commit, env)
  if (builtins.includes('ui')) verifyUiAssets(engine, assets, artifacts.mac)
  return { command, source, ...integration, node: process.version, pnpm, artifacts, cache }
}

// No public writer or receipt-import command. Only the locked formal build
// owns this attempt; both the fresh and cached paths must pass inspect().
function beginRelease(checkout) {
  const { account, file } = releaseLocation(checkout, true)
  function updatePin(value) {
    // Public fingerprint, not a signing key or credential.
    execFileSync(security, ['add-generic-password', '-U', ...item(account), '-w', value, keychain], {
      env: { HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    if (pin(account) !== value) throw Error('Cannot verify release pin')
  }
  let previous
  try { previous = trustedRelease(checkout) } catch { /* no trusted cache: require fresh packaging */ }
  const id = randomUUID()
  const pending = `pending-${id}`
  updatePin(pending)
  return {
    previous,
    publish(result, bytes) {
      if (result.command !== 'mac' || result.source.kind !== 'clean' || pin(account) !== pending) {
        throw Error('Unexpected release attempt')
      }
      const record = JSON.stringify({ format: 1, id, checkout: account, arch: process.arch,
        product: result.source.commit, tree: result.tree, commit: result.commit,
        package: result.artifacts.mac.digest, receipt: receiptDigest(bytes) }) + '\n'
      const temp = `${file}.${id}.tmp`
      writeFileSync(temp, record, { flag: 'wx', mode: 0o600, flush: true })
      const saved = readReleaseFile(temp)
      if (saved.bytes !== record) throw Error('Release changed during publication')
      renameSync(temp, file)
      updatePin(saved.fingerprint)
      if (trustedRelease(checkout).id !== id) throw Error('Release changed during publication')
    },
  }
}

function publish(result, previous, release, env) {
  const output = join(previous, 'build.json')
  const bytes = JSON.stringify(result, null, 2) + '\n'
  if (result.command === 'mac') {
    if (!isDeepStrictEqual(macArtifact(result.commit, env), result.artifacts.mac) ||
        !isDeepStrictEqual(productSource(assetInput(), result.tree), result.source)) throw Error('Release inputs or app changed')
  }
  writeFileSync(output, bytes, { flag: 'wx' })
  renameSync(output, trace)
  if (result.command === 'mac') release.publish(result, bytes)
  console.log(`Verified ${product.name} ${product.version} (${result.source.kind}), DSH ${lock.version}, ${result.tree} | ${trace}`)
  if (release) console.log(`Release verified and saved for product ${result.source.commit}`)
}

// A product-only commit may leave the entire integration unchanged. Compare all
// other fields (including the bundle digest and toolchain) before rebinding it.
function cachedApp(saved, command, record, source, version, env) {
  if (!saved?.cache?.native || !/^[a-f0-9]{64}$/.test(saved.cache.store) || saved.command !== command || saved.commit !== record.commit ||
      saved.tree !== record.tree || saved.source?.split !== source.split || !stagedApp()) return
  let actual
  try {
    actual = inspect(command, record, source, version, env, { priorCache: saved.cache })
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof StaleArtifact)) throw error
    console.log('rebuild: staged app missing or invalid')
    return
  }
  if (isDeepStrictEqual({ ...saved, source }, actual)) return actual
}

function readRecord(path) {
  const stat = lstatSync(path)
  if (realpathSync(path) !== path || !stat.isFile() || stat.nlink !== 1) throw Error(`Invalid build record: ${path}`)
  return JSON.parse(readFileSync(path))
}

function checkTrace(env) {
  const saved = readRecord(trace)
  const pnpm = JSON.parse(readFileSync(join(root, 'package.json'))).packageManager.slice(5)
  // Like an app hit, trace checks the delivered artifacts, not the unused
  // installer's store. Its original digest is only consumed by restore().
  const store = saved.cache?.store
  if (isMac(saved.command) && !/^[a-f0-9]{64}$/.test(store)) throw Error('Invalid installer store digest')
  if (!isDeepStrictEqual(saved, inspect(saved.command, saved, saved.source, pnpm, env, { store }))) throw Error('Stale build record')
  console.log(JSON.stringify(saved, null, 2))
}

function isolatedEnvironment(home) {
  return {
    HOME: home, PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
    DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents'),
    GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    LANG: 'en_US.UTF-8',
  }
}

function checkedStore(store) {
  if (!isAbsolute(store)) throw Error('Expected an absolute pnpm store directory')
  if (resolve(store) !== store || basename(store) === 'v11') throw Error('Invalid pnpm store root; omit the v11 suffix')
  // retainPackage rotates the entire directory, including the private installer store.
  const key = path => path.normalize('NFC').toLowerCase() + sep
  if (key(store).startsWith(key(join(engine, packageCache)))) throw Error('Workspace pnpm store inside desktop package cache')
  let parent = store
  while (!lstatSync(parent, { throwIfNoEntry: false })) parent = dirname(parent)
  if (realpathSync(parent) !== parent) throw Error('Redirected pnpm store')
  mkdirSync(store, { recursive: true, mode: 0o700 })
  if (!lstatSync(store).isDirectory() || realpathSync(store) !== store) throw Error('Invalid pnpm store directory')
  const shards = Array.from({ length: 256 }, (_, i) => `v11/files/${i.toString(16).padStart(2, '0')}`)
  for (const name of ['', 'v11', 'v11/files', 'v11/index.db', ...shards]) {
    const path = join(store, name)
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    if (name === 'v11/index.db' ? !stat.isFile() : !stat.isDirectory()) throw Error('Redirected pnpm store')
    accessSync(path, constants.R_OK | constants.W_OK | (stat.isDirectory() ? constants.X_OK : 0))
  }
  return store
}

function installStore(bin) {
  if (process.env.OLUMI_PNPM_STORE_DIR) return checkedStore(process.env.OLUMI_PNPM_STORE_DIR)
  // Only this query runs outside the temporary profile. Never install with user config.
  const { PATH, PNPM_HOME, XDG_DATA_HOME, XDG_CONFIG_HOME, pnpm_config_store_dir, PNPM_CONFIG_STORE_DIR } = process.env
  try {
    const path = execFileSync(bin, ['store', 'path'], {
      cwd: root, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore'],
      env: { PATH, HOME: homedir(), PNPM_HOME, XDG_DATA_HOME, XDG_CONFIG_HOME, pnpm_config_store_dir, PNPM_CONFIG_STORE_DIR },
    }).trim()
    if (basename(path) === 'v11' && !/[\r\n]/.test(path)) return checkedStore(dirname(path))
  } catch {
    // Discovery and filesystem failures may fall back, never a failed install.
  }
  console.warn('User pnpm store unavailable; using project pnpm store')
  return checkedStore(join(state, 'pnpm-store'))
}

function install(env, assetStage) {
  // An install can replace the engine's own pnpm shim and its dependencies.
  const entry = process.env.npm_execpath
  const caller = entry && /\/pnpm\.[cm]js$/.test(entry) && !entry.startsWith(`${engine}/`) ? realpathSync(entry) : undefined
  const bin = process.env.OLUMI_PNPM_BIN || caller || 'pnpm'
  if (bin !== 'pnpm' && !isAbsolute(bin)) throw Error('Expected an absolute OLUMI_PNPM_BIN')
  if (bin !== 'pnpm' && (!lstatSync(bin).isFile() || realpathSync(bin) !== bin)) throw Error('Unexpected pnpm link')
  const version = execFileSync(bin, ['--version'], { cwd: engine, env, encoding: 'utf8' }).trim()
  for (const dir of [root, engine]) {
    if (JSON.parse(readFileSync(join(dir, 'package.json'))).packageManager !== `pnpm@${version}`) throw Error(`Unexpected pnpm ${version}`)
  }
  const store = installStore(bin)
  const downloads = downloadEnvironment()
  const cache = join(state, 'pnpm-cache')
  if (lstatSync(cache, { throwIfNoEntry: false })) checkOutput(cache)
  execFileSync(bin, ['install', '--frozen-lockfile', '--prefer-offline', `--store-dir=${store}`, `--cache-dir=${cache}`,
    '--package-import-method=copy', '--config.enable-global-virtual-store=false', '--no-side-effects-cache', '--verify-store-integrity'],
    { cwd: engine, env: { ...env, ...downloads, CI: 'true' }, stdio: 'inherit' })
  function run(...args) {
    const script = args[0] === 'run' && args[1]
    let network
    if (script === 'package:desktop:mac:local') network = { ...packagingDownloads(downloads), OLUMI_REGISTRY_STORE: store }
    if (script === 'build:artifacts' || script === 'build:desktop') network = downloads
    const inputs = assetStage && (script === 'build:artifacts' || args.includes('bundle'))
      ? { OLUMI_UI_ASSET_STAGE: assetStage } : {}
    execFileSync(bin, args, { cwd: engine, env: { ...env, ...network, ...inputs }, stdio: 'inherit' })
  }
  return { version, run }
}

export function build(command, args) {
  const start = performance.now()
  const patch = []
  const development = ['verify', 'mac'].includes(command) && args.includes('--development')
  const requested = ['build', 'web', 'desktop', 'mac'].includes(command) && args.includes('--incremental')
  const full = command === 'mac' && args.includes('--full')
  const incremental = command === 'mac' ? !full : requested
  if (command === 'mac' && development) command = 'mac-development'
  if (command === 'plugin') {
    if (args.length !== 1 || !builtins.includes(args[0])) throw Error(`Expected one built-in plugin: ${builtins.join(', ')}`)
  } else if (command === 'dev' && args.length === 2 && args[0] === '--patch') {
    const path = resolve(args[1])
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw Error('Expected a regular dev patch file')
    patch.push('--patch', path)
  } else if (args.length !== Number(requested || full) + Number(development)) throw Error(`Unexpected arguments for ${command}`)
  const profile = mkdtempDisposableSync(join(tmpdir(), 'olumi-profile-'))
  try {
    const env = isolatedEnvironment(realpathSync(profile.path))
    if (command === 'trace') return withPrepareLock(() => checkTrace(env))
    const stage = join(env.HOME, 'mascots')
    const assets = assetInput(stage)
    const assetStage = assets.id === 'none' ? undefined : JSON.stringify({ stage, files: assets.files })
    const source = productSource(assets)
    if (source.kind === 'development' && (command === 'mac' || (command === 'verify' && !development))) {
      throw Error('Uncommitted product changes. Use verify --development for a non-release check.')
    }
    if (command === 'mac' && source.kind !== 'clean') throw Error('Packaging requires a clean product commit')
    if (isMac(command) && process.platform !== 'darwin') throw Error('Packaging requires macOS')
    if (command === 'verify') execFileSync(process.execPath, ['--test', 'tests/*.test.mjs'], {
      cwd: root, stdio: 'inherit', env: { ...env, OLUMI_DSH_SOURCE: process.env.OLUMI_DSH_SOURCE },
    })
    let pnpm
    prepare({ productCommit: command === 'mac' ? source.commit : undefined, onPrepared(record) {
      splitSource(record.tree)
      const previous = mkdtempDisposableSync(join(state, 'previous-'))
      try {
        if (command === 'plugin') {
          const dir = `packages/client/olumi-${args[0]}`
          const name = `@deepseek-ai/dsh-client-olumi-${args[0]}`
          const pkg = JSON.parse(readFileSync(join(engine, dir, 'package.json')))
          if (pkg.name !== name || pkg.version !== lock.version || pkg.dsh?.client?.platform !== 'web') {
            throw Error(`Unexpected built-in plugin: ${name}`)
          }
          const inspectPlugin = quarantinePlugin(dir, previous.path)
          if (args[0] === 'ui') {
            const path = join(engine, dir, 'lib/assets')
            if (lstatSync(path, { throwIfNoEntry: false })) {
              if (realpathSync(path) !== path || git(['ls-files', '--', `${dir}/lib/assets`])) throw Error('Unexpected UI asset output')
              renameSync(path, join(previous.path, 'assets'))
            }
          }
          const tool = install(env, args[0] === 'ui' ? assetStage : undefined)
          tool.run('--filter', name, '--fail-if-no-match', 'run', 'bundle')
          requireIntegration(record.commit, record.tree)
          if (!isDeepStrictEqual(source, productSource(assetInput(), record.tree))) throw Error('Build inputs changed')
          if (args[0] === 'ui') verifyUiAssets(engine, assets)
          console.log(`Built ${name} for ${record.tree} | entry digest ${inspectPlugin()} (not a release build)`)
          return
        }
        checkWorkspace()
        const release = command === 'mac' ? beginRelease(root) : undefined
        const receipt = takePreviousBuild(previous.path, release)
        const saved = receipt?.source?.uiAssets === source.uiAssets ? receipt : undefined
        const tool = install(env, assetStage)
        if (command === 'verify') execFileSync(process.execPath, ['--test', 'tests/runtime-reuse.integration.mjs'], {
          cwd: root, stdio: 'inherit', env: { ...env, OLUMI_DSH_SOURCE: process.env.OLUMI_DSH_SOURCE },
        })
        if (incremental && isMac(command)) {
          const hit = cachedApp(saved, command, record, source, tool.version, env)
          if (hit) {
            console.log('reuse: staged app (verified); skipping compilation and packaging')
            return publish(hit, previous.path, release, env)
          }
        }
        const native = nativeToolchain()
        const changed = []
        const plan = incremental ? planBuild(saved, command, record, tool.version, native, changed) : 'full'
        console.log(plan === 'same' ? 'reuse: artifacts' : 'rebuild: artifacts')
        const retained = isMac(command) ? retainPackage() : undefined
        if (isMac(command)) {
          const checksums = seedElectron(engine, retained)
          if (checksums) env.OLUMI_ELECTRON_CHECKSUMS = JSON.stringify(checksums)
          seedRuntimeDownloads(retained)
        }
        pnpm = tool.run
        if (isMac(command)) env.DSH_SKIP_CUA_HELPER_BUILD = '1'
        const profileArgs = isMac(command) ? ['--profile', 'local', '--stage-dsh-docs'] : []
        const delta = isMac(command) && plan === 'sources' && compileDelta({ changed, env, run: pnpm, profileArgs })
        const rebuild = plan !== 'same' && !delta
        if (rebuild) {
          quarantineArtifacts(command, previous.path)
          if (plan === 'sources') {
            console.log('reuse: native build; rebuild: libraries, desktop bundle, client and web')
            env.OLUMI_REUSE_NATIVE = '1'
          }
          pnpm('run', 'build:artifacts', ...profileArgs)
        }
        pnpm('run', 'build:check')
        if (builtins.includes('ui')) pnpm('exec', 'tsc', '-p', 'packages/client/olumi-ui/presentation')
        if (needsDesktop(command) && rebuild) pnpm('run', 'build:desktop')
        if (isMac(command)) {
          if (builtins.includes('ui')) verifyUiAssets(engine, assets)
          if (!rebuild) env.OLUMI_REUSE_SHELL = '1'
          let releaseBase
          if (plan !== 'full') releaseBase = restorePackages(retained, saved.cache, previous.path, env)
          else console.log('rebuild: primary-runtime, vendor, native tarballs')
          env.OLUMI_LOCAL_BUILD = record.commit
          const prior = stagedApp()
          try { pnpm('run', 'package:desktop:mac:local') } finally { if (releaseBase) releaseBase() }
          if (stagedApp() === prior) throw Error('No new staged olumi.app')
        }
        if (command === 'verify') {
          if (builtins.includes('ui')) {
            pnpm('exec', 'vitest', 'run', '--maxWorkers=2', '--config', 'packages/client/olumi-ui/presentation/vitest.config.mjs')
            pnpm('exec', 'node', '--test', 'packages/client/olumi-ui/presentation/scripts/compile.test.mjs')
          }
          pnpm('exec', 'vitest', 'run', '--maxWorkers=2', ...regressions)
          pnpm('run', 'test:snapshot', 'snapshots/session/headless.snapshot.ts', '-t',
            'replays (subagent-project-directory|bash-execution-env) through dsh')
        }
        const result = inspect(command, record, source, tool.version, env)
        if (result.cache.native !== native) throw Error('Native toolchain changed during build')
        publish(result, previous.path, release, env)
      } finally {
        previous.remove()
      }
    } })
    if (isMac(command)) console.log(`package:mac ${((performance.now() - start) / 1000).toFixed(2)}s`)
    if (command === 'dev') pnpm('run', 'dsh', 'web', ...patch, '--no-open', '--port', '0')
  } finally {
    profile.remove()
  }
}
