import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { builtins, dirtyCheckout, engine, git, lock, prepare, product, requireIntegration, root, state, withPrepareLock } from './engine.mjs'
import { digest, inspectArtifacts, needsDesktop, quarantineArtifacts, quarantinePlugin, stagedApp, trace } from './artifacts.mjs'

const commands = ['build', 'web', 'desktop', 'mac', 'verify', 'dev']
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

function splitSource() {
  const split = process.env.OLUMI_DSH_SPLIT
  if (split === undefined) return {}
  const cwd = process.env.OLUMI_DSH_SOURCE
  if (!cwd || !/^[a-f0-9]{40}$/.test(split) || realpathSync(cwd) !== cwd) {
    throw Error('Expected the split checkout root in OLUMI_DSH_SOURCE and a full commit in OLUMI_DSH_SPLIT')
  }
  const run = args => git(args, { cwd }).trim()
  if (run(['rev-parse', '--show-toplevel', 'HEAD', 'HEAD^{tree}']) !== [cwd, split, lock.tree].join('\n') || dirtyCheckout(run)) {
    throw Error('Expected a clean split checkout at the requested commit matching the locked product tree')
  }
  return { split }
}

function productSource() {
  const files = ['package.json', 'scripts', 'engine', 'product', 'tests', 'modules', 'plugins', 'desktop', 'docs'].filter(name => existsSync(join(root, name)))
  const sha256 = digest(root, files)
  const paired = splitSource()
  if (!existsSync(join(root, '.git'))) return { kind: 'snapshot', sha256, ...paired }
  const run = args => git(args, { cwd: root }).trim()
  const commit = run(['rev-parse', '--verify', 'HEAD'])
  return { kind: dirtyCheckout(run) ? 'development' : 'clean', commit, sha256, ...paired }
}

function inspect(command, record, source, pnpm, env) {
  const integration = requireIntegration(record.commit)
  if (!commands.includes(command) || !isDeepStrictEqual(source, productSource())) throw Error('Build inputs changed')
  const artifacts = inspectArtifacts(command, record.commit, env)
  return { command, source, ...integration, node: process.version, pnpm, artifacts }
}

function readRecord(path) {
  const stat = lstatSync(path)
  if (realpathSync(path) !== path || !stat.isFile() || stat.nlink !== 1) throw Error(`Invalid build record: ${path}`)
  return JSON.parse(readFileSync(path))
}

function checkTrace(env) {
  const saved = readRecord(trace)
  const pnpm = JSON.parse(readFileSync(join(root, 'package.json'))).packageManager.slice(5)
  if (!isDeepStrictEqual(saved, inspect(saved.command, saved, saved.source, pnpm, env))) throw Error('Stale build record')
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

function install(env) {
  const store = process.env.OLUMI_PNPM_STORE_DIR || join(state, 'pnpm-store')
  if (!isAbsolute(store)) throw Error('Expected an absolute pnpm store directory')
  if (!existsSync(store) && realpathSync(dirname(store)) === dirname(store)) mkdirSync(store, { mode: 0o700 })
  if (!lstatSync(store).isDirectory() || realpathSync(store) !== store) throw Error('Invalid pnpm store directory')
  if (lstatSync(join(store, 'v11'), { throwIfNoEntry: false })?.isSymbolicLink()) throw Error('Redirected pnpm store')
  const local = [engine, root].map(dir => join(dir, 'node_modules/.bin/pnpm')).find(existsSync)
  const bin = process.env.OLUMI_PNPM_BIN || local || 'pnpm'
  if (bin !== 'pnpm' && !isAbsolute(bin)) throw Error('Expected an absolute OLUMI_PNPM_BIN')
  if (bin !== 'pnpm' && (!lstatSync(bin).isFile() || realpathSync(bin) !== bin)) throw Error('Unexpected pnpm link')
  const version = execFileSync(bin, ['--version'], { cwd: engine, env, encoding: 'utf8' }).trim()
  for (const dir of [root, engine]) {
    if (JSON.parse(readFileSync(join(dir, 'package.json'))).packageManager !== `pnpm@${version}`) throw Error(`Unexpected pnpm ${version}`)
  }
  execFileSync(bin, ['install', '--frozen-lockfile', '--prefer-offline', `--store-dir=${store}`, '--package-import-method=copy'],
    { cwd: engine, env: { ...env, CI: 'true' }, stdio: 'inherit' })
  return { version, run: (...args) => execFileSync(bin, args, { cwd: engine, env, stdio: 'inherit' }) }
}

export function build(command, args) {
  const patch = []
  const development = command === 'verify' && args.length === 1 && args[0] === '--development'
  if (command === 'plugin') {
    if (args.length !== 1 || !builtins.includes(args[0])) throw Error(`Expected one built-in plugin: ${builtins.join(', ')}`)
  } else if (command === 'dev' && args.length === 2 && args[0] === '--patch') {
    const path = resolve(args[1])
    if (realpathSync(path) !== path || !lstatSync(path).isFile()) throw Error('Expected a regular dev patch file')
    patch.push('--patch', path)
  } else if (args.length && !development) throw Error(`Unexpected arguments for ${command}`)
  const profile = mkdtempDisposableSync(join(tmpdir(), 'olumi-profile-'))
  try {
    const env = isolatedEnvironment(realpathSync(profile.path))
    if (command === 'trace') return withPrepareLock(() => checkTrace(env))
    const source = productSource()
    if (source.kind === 'development' && (command === 'mac' || (command === 'verify' && !development))) {
      throw Error('Uncommitted product changes. Use verify --development for a non-release check.')
    }
    if (command === 'mac' && source.kind !== 'clean') throw Error('Packaging requires a clean product commit')
    if (command === 'mac' && process.platform !== 'darwin') throw Error('Packaging requires macOS')
    if (command === 'verify') execFileSync(process.execPath, ['--test', 'tests/*.test.mjs'], {
      cwd: root, stdio: 'inherit', env: { ...env, OLUMI_DSH_SOURCE: process.env.OLUMI_DSH_SOURCE },
    })
    let pnpm
    prepare({ onPrepared(record) {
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
          const tool = install(env)
          tool.run('--filter', name, '--fail-if-no-match', 'run', 'bundle')
          requireIntegration(record.commit)
          if (!isDeepStrictEqual(source, productSource())) throw Error('Build inputs changed')
          console.log(`Built ${name} for ${record.tree} | entry digest ${inspectPlugin()} (not a release build)`)
          return
        }
        quarantineArtifacts(command, previous.path)
        const tool = install(env)
        pnpm = tool.run
        pnpm('run', 'build:artifacts')
        pnpm('run', 'build:check')
        if (needsDesktop(command)) pnpm('run', 'build:desktop')
        if (command === 'mac') {
          const prior = stagedApp()
          pnpm('run', 'package:desktop:mac:local')
          if (stagedApp() === prior) throw Error('No new staged olumi.app')
        }
        if (command === 'verify') {
          pnpm('exec', 'vitest', 'run', '--maxWorkers=2', ...regressions)
          pnpm('run', 'test:snapshot', 'snapshots/session/headless.snapshot.ts', '-t',
            'replays (subagent-project-directory|bash-execution-env) through dsh')
        }
        const result = inspect(command, record, source, tool.version, env)
        const output = join(previous.path, 'build.json')
        writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
        renameSync(output, trace)
        console.log(`Verified ${product.name} ${product.version} (${source.kind}), DSH ${lock.version}, ${record.tree} | ${trace}`)
      } finally {
        previous.remove()
      }
    } })
    if (command === 'dev') pnpm('run', 'dsh', 'web', ...patch, '--no-open', '--port', '0')
  } finally {
    profile.remove()
  }
}
