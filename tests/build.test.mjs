import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { downloadEnvironment } from '../scripts/downloads.mjs'

const source = join(import.meta.dirname, '..')
const json = path => JSON.parse(readFileSync(path))
function put(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof data === 'string' ? data : JSON.stringify(data))
}

// The real CLI assembles a small local upstream. Substitute only the external toolchain.
function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'olumi-build-')))
  t.after(() => rmSync(dir, { recursive: true }))
  const root = join(dir, 'product')
  const upstream = join(dir, 'upstream')
  const engine = join(root, '.olumi/engine')
  const bin = join(dir, 'pnpm')
  const store = join(dir, 'store')
  const log = join(dir, 'calls')
  const env = { PATH: `${dir}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir,
    OLUMI_DSH_SOURCE: upstream, OLUMI_PNPM_BIN: bin, OLUMI_PNPM_STORE_DIR: store,
    OPENAI_API_KEY: 'private', SSH_AUTH_SOCK: 'private', DSH_HOME: dir, DSH_AGENTS_HOME: dir,
    npm_config_userconfig: 'private', XDG_CONFIG_HOME: dir, GIT_CONFIG_NOSYSTEM: '1' }
  function snapshot(cwd) {
    const git = (...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
    git('init', '-q')
    git('add', '.')
    const tree = git('write-tree')
    const commit = git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit-tree', tree, '-m', 'synthetic')
    git('update-ref', 'HEAD', commit)
    return { tree, commit }
  }
  for (const file of ['scripts', 'package.json', '.gitignore', 'product/product.json']) {
    cpSync(join(source, file), join(root, file), { recursive: true })
  }
  // Never touch the login keychain or real home, even in packaging fixtures.
  const security = join(dir, 'security')
  writeFileSync(security, `#!${process.execPath}
    const fs = require('node:fs'), args = process.argv.slice(2)
    const file = process.env.HOME + '/pin-' + args[args.indexOf('-a') + 1]
    if (args[0] === 'add-generic-password') fs.writeFileSync(file, args[args.indexOf('-w') + 1])
    else if (args[0] === 'find-generic-password') process.stdout.write(fs.readFileSync(file))
    else process.exit(1)`, { mode: 0o700 })
  const adapter = join(root, 'scripts/release-keychain.mjs')
  const code = readFileSync(adapter, 'utf8').replace('userInfo().homedir', JSON.stringify(dir))
    .replace("'/usr/bin/security'", JSON.stringify(security))
  assert.ok(!code.includes('/usr/bin/security') && code.includes(JSON.stringify(security)) && code.includes(JSON.stringify(dir)))
  put(adapter, code)
  put(join(upstream, '.gitignore'), 'node_modules/\nlib/\ndist/\n.env\n.dsh-build/\n.artifacts/\n.build/\n.desktop-build/\n')
  put(join(upstream, 'packages/computer-use/cua-macos/native/Package.swift'), '// fixture')
  put(join(upstream, 'package.json'), { type: 'module', version: '1.0.0', packageManager: 'pnpm@11.28.5' })
  // Simulate DSH's record contract with one split client and its assets, not the full bundler.
  put(join(upstream, 'scripts/client-build-environment.ts'), `
    import { createHash } from 'node:crypto'
    import { globSync, readFileSync } from 'node:fs'
    import { join } from 'node:path'
    import { isDeepStrictEqual } from 'node:util'
    export const CLIENT_BUILD_RECORD_PATH = '.dsh-build/client-build-environment.json'
    export function artifacts(root) {
      const files = globSync(['packages/*/*/lib/client*.js', 'packages/*/*/lib/assets/*'], {cwd: root}).sort()
      const hash = createHash('sha256')
      for (const name of files) hash.update(name).update(readFileSync(join(root, name)))
      return { fileCount: files.length, sha256: hash.digest('hex') }
    }
    export function readClientBuildRecord(root, expected) {
      const record = JSON.parse(readFileSync(join(root, CLIENT_BUILD_RECORD_PATH)))
      if (expected && !isDeepStrictEqual(record.environment, expected)) throw Error('client build environment differs')
      if (!isDeepStrictEqual(record.artifacts, artifacts(root))) throw Error('client artifacts differ')
      return record
    }`)
  put(join(upstream, 'apps/desktop/package.json'), { version: '1.0.0', main: 'lib/main.js' })
  put(join(upstream, 'apps/desktop/scripts/macos-deployment-bundle.ts'), `
    import { readFileSync } from 'node:fs'
    export function inspectBundle(path) {
      return { commit: readFileSync(path + '/commit', 'utf8'), version: '1.0.0', digest: 'a'.repeat(64) }
    }`)
  put(join(upstream, 'apps/desktop-host/package.json'), { version: '1.0.0', main: 'lib/index.js' })
  put(join(upstream, 'apps/desktop/scripts/desktop-package-environment.mjs'),
    `export function localUnsignedPackageEnvironment() { return { DSH_DESKTOP_APP_ID: 'com.deepseek.harness' } }`)
  put(join(upstream, 'apps/desktop/scripts/electron-builder-config.mjs'), `
    import { existsSync } from 'node:fs'
    import { resolve } from 'node:path'
    export function createElectronBuilderConfig(env) {
      const icon = resolve('apps/desktop/resources/olumi/M59-Mac-Light')
      return { productName: 'olumi', appId: existsSync('../wrong-id') ? 'invalid' : env.DSH_DESKTOP_APP_ID,
        executableName: 'DeepSeek Harness', mac: { icon: icon + '.icns' }, extraResources: [{to:'icon.png', from: icon + '.png'}],
        extraMetadata: { dshLocalDeployment: env.DSH_DESKTOP_STAGE_LOCAL === '1', dshLocalCheckout: process.cwd() } }
    }`)
  for (const ext of ['icns', 'png']) put(join(upstream, `apps/desktop/resources/olumi/M59-Mac-Light.${ext}`), 'icon')
  const { tree, commit } = snapshot(upstream)
  put(join(root, 'engine/overlay.json'), { patches: [], files: [] })
  put(join(root, 'tests/sample.test.mjs'), `import { test } from 'node:test'; test('product', () => {})`)
  put(join(root, 'tests/runtime-reuse.integration.mjs'), `
    import { existsSync, writeFileSync } from 'node:fs'
    if (!existsSync('.olumi/prepare.lock') || !existsSync('.olumi/installed')) throw Error('unprepared integration')
    writeFileSync('.olumi/runtime-tested', 'passed')`)
  put(join(root, 'engine/engine.lock.json'), { version: '1.0.0', repository: upstream, baseTree: tree, commit })
  const product = snapshot(root)
  mkdirSync(store)
  writeFileSync(bin, `#!/usr/bin/env node
    const fs = require('node:fs')
    const put = (file, data) => {
      fs.mkdirSync(require('node:path').dirname(file), {recursive:true})
      fs.writeFileSync(file, data)
    }
    const args = process.argv.slice(2)
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, env: process.env })+'\\n')
    if (args[0] === '--version') console.log('11.28.5')
    if (args.join(' ') === 'store path') console.log((process.env.PNPM_CONFIG_STORE_DIR || process.env.HOME + '/shared/store') + '/v11')
    if (args[0] === 'install' && fs.existsSync('../fail-install')) process.exit(2)
    if (args[0] === 'install') put('../installed', 'ok')
    if (args[1] === 'build:check' && fs.existsSync('../switch-cc')) {
      fs.writeFileSync(${JSON.stringify(join(dir, 'cc'))}, '#!/bin/sh\\necho two\\n')
    }
    if (args.includes('bundle') && !fs.existsSync('../skip')) {
      put('packages/client/olumi-example/lib/index.js', 'export function apply() {}')
      put('packages/client/olumi-example/lib/client.js', '/* client bundle */')
    }
    if (args[1] === 'build:artifacts' && !fs.existsSync('../skip')) {
      put('apps/web/dist/index.html', '<script type="module" src="./assets/main.js"></script>')
      put('apps/web/dist/assets/main.js', 'console.log("ok")')
      put('.artifacts/native/bin/generated', 'output')
      put('packages/api/session-controller/lib/typert.host.js', 'export const generated = true')
      put('packages/core/tools/lib/shared-' + (fs.existsSync('../edited') ? 'new' : 'old') + '.js', 'chunk')
      put('apps/desktop-host/lib/index.js', 'export const host = true')
      put('packages/client/viewer/lib/client.js', 'import "./client.viewer.js"')
      put('packages/client/viewer/lib/client.viewer.js', 'export const viewer = true')
      put('packages/client/viewer/lib/assets/viewer.css', '.viewer {}')
      const client = require(process.cwd() + '/scripts/client-build-environment.ts')
      const commit = require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'})
      const environment = { DSH_CLIENT_COMMIT_HASH: commit.slice(0, 7), DSH_CLIENT_VERSION: '1.0.0' }
      if (fs.existsSync('../wrong-version')) environment.DSH_CLIENT_VERSION = '0.9.0'
      if (!fs.existsSync('../skip-client-record')) {
        put(client.CLIENT_BUILD_RECORD_PATH, JSON.stringify({ formatVersion: 1, environment, artifacts: client.artifacts(process.cwd()) }))
      }
    }
    if (args[1] === 'build:desktop' && !fs.existsSync('../skip-desktop')) {
      put('apps/desktop/lib/main.js', 'export const main = true')
      put('apps/desktop/lib/preload-app.cjs', 'module.exports = {}')
    }
    if (args[1] === 'package:desktop:mac:local' && fs.existsSync('../stage')) {
      const target = 'apps/desktop/.desktop-build/targets/mac-' + process.arch
      const store = 'apps/desktop/.desktop-build/pnpm-store/v11/'
      if (process.env.OLUMI_REUSE_DSH) {
        for (const name of ['dsh/node_modules/a/main.js', 'archives/a.tgz', 'index.json']) {
          if (fs.readFileSync(target + '/olumi-base/' + name, 'utf8') !== 'pristine') process.exit(24)
        }
      }
      for (const name of ['dsh/node_modules/a/main.js', 'packed/dsh/a.tgz', 'olumi-archives.json']) {
        put(target + '/' + name, 'pristine')
      }
      if (process.env.OLUMI_REUSE_PACKAGES) {
        if (fs.readFileSync(target + '/packed/vendor/member.tgz', 'utf8') !== 'vendor') process.exit(20)
        if (fs.readFileSync(target + '/runtime/primary-runtime/runtime.json', 'utf8') !== 'primary') process.exit(21)
        if (process.env.OLUMI_REUSE_DSH && fs.existsSync(store + 'files/entry')) process.exit(25)
        if (!process.env.OLUMI_REUSE_DSH && fs.existsSync(store + 'files/entry') && fs.readFileSync(store + 'files/entry', 'utf8') !== 'verified') process.exit(22)
        if (fs.existsSync(store + 'file+local.tgz')) process.exit(23)
      } else {
        put(target + '/packed/vendor/member.tgz', 'vendor')
        put(target + '/packed/landlock/native.tgz', 'native')
        put(target + '/runtime/primary-runtime/runtime.json', 'primary')
        put(store + 'files/entry', 'verified')
        put(store + 'index.db', 'index')
        put(store + 'file+local.tgz', 'stale local package')
      }
      const app = 'apps/desktop/.desktop-build/targets/mac-' + process.arch + '/local-install/olumi.app'
      put(app + '/commit', require('node:child_process').execFileSync('git', ['rev-parse', 'HEAD'], {encoding:'utf8'}).trim())
      put(app + '/Contents/Info.plist', '<plist version="1.0"><dict><key>CFBundleDisplayName</key><string>olumi</string></dict></plist>')
      put(app + '/Contents/Resources/icon.png', 'icon')
      put('node_modules/tsx/package.json', JSON.stringify({exports:{'./esm':'./esm.mjs'}}))
      put('node_modules/tsx/esm.mjs', '') // Node can load the fixture inspector without a TS loader.
      const { CLIENT_BUILD_RECORD_PATH } = require(process.cwd() + '/scripts/client-build-environment.ts')
      const record = JSON.parse(fs.readFileSync(CLIENT_BUILD_RECORD_PATH))
      if (!fs.existsSync('../keep-ordinary')) record.environment.DSH_CLIENT_BUILD_PROFILE = 'local'
      put(CLIENT_BUILD_RECORD_PATH, JSON.stringify(record))
    }
  `, { mode: 0o755 })
  function run(command, ...args) {
    return spawnSync(process.execPath, ['scripts/cli.mjs', command, ...args], { cwd: root, env, encoding: 'utf8' })
  }
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse)
  return { root, engine, dir, env, product, store, calls, run }
}

test('plugin rebuild targets one mapped package, isolates credentials and cannot attest a release', t => {
  const { root, engine, calls, run } = fixture(t)
  const from = 'plugins/example/package.json'
  const name = '@deepseek-ai/dsh-client-olumi-example'
  put(join(root, from), { name, version: '1.0.0', dsh: { client: { platform: 'web' } } })
  put(join(root, 'engine/overlay.json'), { patches: [], files: [{ from, to: 'packages/client/olumi-example/package.json' }] })
  const refresh = run('refresh')
  assert.equal(refresh.status, 0, refresh.stderr)
  for (const id of ['../example', '*', 'unmapped', '--help']) assert.match(run('plugin', id).stderr, /built-in plugin/)
  const result = run('plugin', 'example')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(calls().filter(c => c.args.includes('bundle')).map(c => c.args), [
    ['--filter', name, '--fail-if-no-match', 'run', 'bundle'],
  ])
  assert.ok(calls().every(c => !Object.values(c.env).includes('private') && !c.args.includes('build:artifacts')))
  assert.ok(existsSync(join(engine, 'packages/client/olumi-example/lib/client.js')))
  assert.equal(existsSync(join(root, '.olumi/build.json')), false)
  put(join(root, '.olumi/skip'), '')
  assert.match(run('plugin', 'example').stderr, /missing artifact/i)
})

test('install queries the user store without exposing user settings to the engine', t => {
  const { dir, root, env, calls, run } = fixture(t)
  delete env.OLUMI_PNPM_STORE_DIR
  const shared = join(dir, 'shared/store')
  const result = run('web')
  assert.equal(result.status, 0, result.stderr)
  const install = calls().find(c => c.args[0] === 'install')
  assert.ok(install.args.includes(`--store-dir=${shared}`))
  assert.ok(install.args.includes('--prefer-offline') && install.args.includes('--package-import-method=copy'))
  assert.ok(install.args.includes('--no-side-effects-cache') && install.args.includes('--verify-store-integrity'))
  assert.notEqual(install.env.HOME, dir)
  assert.ok(calls().every(c => !Object.values(c.env).includes('private')))
  symlinkSync(dir, join(shared, 'v11'))
  assert.equal(run('web').status, 0)
  assert.ok(calls().filter(c => c.args[0] === 'install').at(-1).args.includes(`--store-dir=${root}/.olumi/pnpm-store`))
  env.OLUMI_PNPM_STORE_DIR = shared
  assert.match(run('web').stderr, /Redirected pnpm store/)
  env.OLUMI_PNPM_STORE_DIR = 'relative'
  assert.match(run('web').stderr, /absolute pnpm store/)
})

test('a workspace store cannot be part of the desktop package being rotated', { skip: process.platform !== 'darwin' }, t => {
  const { root, engine, env, run, calls } = fixture(t)
  put(join(root, '.olumi/stage'), '')
  assert.equal(run('prepare').status, 0)
  const cache = join(engine, 'apps/desktop/.desktop-build')
  const store = join(cache, 'pnpm-store')
  put(join(store, 'marker'), 'keep')
  env.OLUMI_PNPM_STORE_DIR = store
  const explicit = run('mac', '--development', '--full')
  assert.match(explicit.stderr, /desktop package cache/)
  assert.equal(readFileSync(join(store, 'marker'), 'utf8'), 'keep')
  assert.ok(!calls().some(c => c.args[0] === 'install'))
  delete env.OLUMI_PNPM_STORE_DIR
  env.PNPM_CONFIG_STORE_DIR = join(cache, 'another-store')
  const automatic = run('mac', '--development', '--full')
  assert.equal(automatic.status, 0, automatic.stderr)
  assert.match(automatic.stderr, /using project pnpm store/)
  assert.equal(calls().find(c => c.args[1] === 'package:desktop:mac:local').env.OLUMI_REGISTRY_STORE, join(root, '.olumi/pnpm-store'))
})

test('a linked content shard forces fallback unless the user explicitly chose the store', t => {
  const { dir, root, env, calls, run } = fixture(t)
  const shared = join(dir, 'shared/store')
  const target = join(dir, 'outside')
  mkdirSync(target)
  mkdirSync(join(shared, 'v11/files'), { recursive: true })
  symlinkSync(target, join(shared, 'v11/files/aa'))
  delete env.OLUMI_PNPM_STORE_DIR
  const result = run('web')
  assert.equal(result.status, 0, result.stderr)
  assert.ok(calls().find(c => c.args[0] === 'install').args.includes(`--store-dir=${root}/.olumi/pnpm-store`))
  env.OLUMI_PNPM_STORE_DIR = shared
  assert.match(run('web').stderr, /Redirected pnpm store/)
  assert.equal(calls().filter(c => c.args[0] === 'install').length, 1)
  assert.deepEqual(readdirSync(target), [])
})

test('only enabled local macOS proxies are discovered and caller settings win', () => {
  const settings = () => `
  ExceptionsList : <array> {
    0 : localhost
    1 : *.example.org
  }
  HTTPEnable : 1
  HTTPProxy : 127.0.0.1
  HTTPPort : 8123
  HTTPSEnable : 1
  HTTPSProxy : ::1
  HTTPSPort : 8124`
  const system = downloadEnvironment({}, settings)
  assert.equal(system.HTTP_PROXY, 'http://127.0.0.1:8123')
  assert.equal(system.https_proxy, 'http://[::1]:8124')
  assert.equal(system.NO_PROXY, 'localhost,.example.org')
  assert.deepEqual(downloadEnvironment({ NO_PROXY: '*' }, settings), { NO_PROXY: '*', no_proxy: '*' })
  assert.deepEqual(downloadEnvironment({}, () => ''), {})
  const disabled = () => settings().replace('HTTPEnable : 1', 'HTTPEnable : 0').replace('::1', 'remote.invalid')
  assert.equal(downloadEnvironment({}, disabled).HTTP_PROXY, undefined)
  assert.equal(downloadEnvironment({}, disabled).HTTPS_PROXY, undefined)
  const explicit = downloadEnvironment({ all_proxy: 'http://localhost:8125', HTTPS_PROXY: 'http://localhost:8126' }, settings)
  assert.equal(explicit.http_proxy, 'http://localhost:8125')
  assert.equal(explicit.pnpm_config_http_proxy, 'http://localhost:8125')
  assert.equal(explicit.https_proxy, 'http://localhost:8126')
  assert.throws(() => downloadEnvironment({ HTTPS_PROXY: 'http://user:secret@localhost:8127' }),
    error => /without credentials/.test(error.message) && !error.message.includes('secret'))
})

test('install and package downloads receive explicit proxy settings but dev stays isolated', t => {
  const { root, env, calls, run } = fixture(t)
  env.https_proxy = 'http://127.0.0.1:18888'
  env.http_proxy = 'http://127.0.0.1:18889'
  env.NO_PROXY = 'example.org'
  env.NODE_TLS_REJECT_UNAUTHORIZED = '0'
  env.NODE_EXTRA_CA_CERTS = 'private'
  const result = run('dev')
  assert.equal(result.status, 0, result.stderr)
  const install = calls().find(c => c.args[0] === 'install')
  assert.equal(install.env.https_proxy, env.https_proxy)
  assert.equal(install.env.HTTPS_PROXY, env.https_proxy)
  assert.equal(install.env.pnpm_config_http_proxy, env.http_proxy)
  assert.equal(install.env.no_proxy, env.NO_PROXY)
  assert.equal(install.env.NODE_TLS_REJECT_UNAUTHORIZED, undefined)
  assert.ok(calls().every(c => !Object.values(c.env).includes('private')))
  assert.equal(calls().at(-1).env.HTTPS_PROXY, undefined)
  if (process.platform === 'darwin') {
    put(join(root, '.olumi/stage'), '')
    const mac = run('mac')
    assert.equal(mac.status, 0, mac.stderr)
    const pack = calls().find(c => c.args.includes('package:desktop:mac:local'))
    assert.equal(pack.env.OLUMI_REGISTRY_STORE, env.OLUMI_PNPM_STORE_DIR)
    assert.ok(calls().every(c => !c.env.OLUMI_REGISTRY_STORE || c.args.includes('package:desktop:mac:local')))
    assert.equal(pack.env.HTTPS_PROXY, env.https_proxy)
    assert.equal(pack.env.NODE_USE_ENV_PROXY, '1')
    assert.equal(pack.env.NO_PROXY, pack.env.no_proxy)
    for (const host of [env.NO_PROXY, 'localhost', '127.0.0.1', '::1']) assert.ok(pack.env.NO_PROXY.split(',').includes(host))
  }
})

test('dev isolates the profile and credentials while forwarding only an explicit patch', t => {
  const { dir, env, calls, run, store } = fixture(t)
  const patch = join(dir, 'trusted patch.yml')
  put(patch, '{}')
  const result = run('dev', '--patch', patch)
  assert.equal(result.status, 0, result.stderr)
  for (const { env: child } of calls()) {
    assert.notEqual(child.HOME, env.HOME)
    assert.ok(child.DSH_HOME.startsWith(`${child.HOME}/`))
    assert.ok(child.DSH_AGENTS_HOME.startsWith(`${child.HOME}/`))
    assert.ok(!Object.values(child).includes('private'))
    assert.notEqual(child.XDG_CONFIG_HOME, env.XDG_CONFIG_HOME)
  }
  const commands = calls().map(c => c.args)
  const install = commands.find(args => args[0] === 'install')
  assert.ok(install.includes('--frozen-lockfile') && install.includes(`--store-dir=${store}`))
  assert.deepEqual(commands.slice(-3), [['run', 'build:artifacts'], ['run', 'build:check'],
    ['run', 'dsh', 'web', '--patch', patch, '--no-open', '--port', '0']])
})

test('paired builds require the clean split checkout at the requested commit and product tree', t => {
  const { root, env, run, calls } = fixture(t)
  const pinned = json(join(root, 'engine/engine.lock.json'))
  env.OLUMI_DSH_SPLIT = '0'.repeat(40)
  assert.match(run('web').stderr, /split checkout/i)
  env.OLUMI_DSH_SPLIT = pinned.commit
  const built = run('web')
  assert.equal(built.status, 0, built.stderr)
  assert.equal(json(join(root, '.olumi/build.json')).source.split, pinned.commit)
  const count = calls().length
  put(join(env.OLUMI_DSH_SOURCE, 'work-in-progress'), 'local edit')
  assert.match(run('trace').stderr, /split checkout/i)
  assert.match(run('web').stderr, /split checkout/i)
  assert.equal(calls().length, count)
  rmSync(join(env.OLUMI_DSH_SOURCE, 'work-in-progress'))
  put(join(root, 'modules/extra'), 'product only')
  put(join(root, 'engine/overlay.json'), { patches: [], files: [{ from: 'modules/extra', to: 'extra' }] })
  assert.match(run('web').stderr, /split checkout/i)
})

test('a successful tool exit cannot reuse a previous Web build', t => {
  const { root, run } = fixture(t)
  const first = run('web')
  assert.equal(first.status, 0, first.stderr)
  put(join(root, '.olumi/skip'), '')
  const skipped = run('web')
  assert.notEqual(skipped.status, 0)
  assert.match(skipped.stderr, /apps\/web\/dist/)
  assert.equal(existsSync(join(root, '.olumi/build.json')), false)
})

test('incremental web checks again, reuses verified output only and recovers from a failed rebuild', t => {
  const { root, engine, calls, run } = fixture(t)
  const build = () => {
    const result = run('web', '--incremental')
    assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  const count = step => calls().filter(c => c.args[1] === step).length
  build()
  assert.match(build(), /reuse: artifacts/)
  assert.equal(count('build:artifacts'), 1)
  assert.equal(count('build:check'), 2)
  put(join(engine, 'packages/api/session-controller/lib/typert.host.js'), 'stale')
  put(join(root, '.olumi/skip'), '')
  assert.notEqual(run('web', '--incremental').status, 0)
  assert.notEqual(run('trace').status, 0)
  rmSync(join(root, '.olumi/skip'))
  build()
  assert.equal(count('build:artifacts'), 3)
  assert.equal(run('trace').status, 0)
  put(join(root, 'scripts/cli.mjs'), readFileSync(join(root, 'scripts/cli.mjs'), 'utf8') + '// change\n')
  build()
  assert.equal(count('build:artifacts'), 4)
  put(join(root, '.olumi/fail-install'), '')
  assert.notEqual(run('web', '--incremental').status, 0)
  assert.notEqual(run('trace').status, 0)
})

test('a trace binds the product revision, engine checkout and actual Web assets without rebuilding', t => {
  const { root, product, engine, run, calls } = fixture(t)
  const result = run('web')
  assert.equal(result.status, 0, result.stderr)
  const trace = json(join(root, '.olumi/build.json'))
  const pinned = json(join(root, 'engine/engine.lock.json'))
  assert.equal(trace.source.commit, product.commit)
  assert.equal(trace.source.kind, 'clean')
  assert.equal(trace.product.version, json(join(root, 'package.json')).version)
  assert.equal(trace.engine, pinned.commit)
  assert.equal(trace.tree, json(join(root, '.olumi/candidate.json')).tree)
  assert.equal(trace.commit, json(join(root, '.olumi/candidate.json')).commit)
  assert.equal(trace.pnpm, '11.28.5')
  const count = calls().length
  const verified = run('trace')
  assert.equal(verified.status, 0, verified.stderr)
  const candidate = join(root, '.olumi/candidate.json')
  const original = json(candidate)
  put(candidate, { ...original, commit: 'wrong' })
  assert.match(run('trace').stderr, /stale|changed/i)
  put(candidate, original)
  put(join(engine, 'apps/web/dist/assets/main.js'), 'console.log("tampered")')
  assert.match(run('trace').stderr, /stale|changed/i)
  assert.equal(calls().length, count)
})

test('trace refuses a replaced base ref, interrupted index or redirected objects without repairing them', t => {
  const { root, engine, run, calls } = fixture(t)
  const build = run('web')
  assert.equal(build.status, 0, build.stderr)
  const count = calls().length
  const record = join(root, '.olumi/build.json')
  const before = readFileSync(record)
  const base = join(engine, '.git/refs/olumi/base')
  const pinned = readFileSync(base)
  const wrong = `${json(record).commit}\n`
  put(base, wrong)
  const rejected = run('trace')
  assert.notEqual(rejected.status, 0)
  assert.match(rejected.stderr, /base/i)
  assert.equal(readFileSync(base, 'utf8'), wrong)
  writeFileSync(base, pinned)
  for (const marker of ['config.lock', 'index.lock', 'objects/info/alternates', 'info/grafts']) {
    const path = join(engine, '.git', marker)
    put(path, '')
    assert.match(run('trace').stderr, /redirected|interrupted/i)
    assert.match(run('prepare').stderr, /redirected|interrupted/i)
    rmSync(path)
  }
  rmSync(join(engine, '.git/index'))
  assert.notEqual(run('trace').status, 0)
  assert.equal(existsSync(join(engine, '.git/index')), false)
  assert.deepEqual(readFileSync(record), before)
  assert.equal(calls().length, count)
})

test('desktop fails closed on a changed local application ID or stale shell', t => {
  const { root, run, calls } = fixture(t)
  put(join(root, '.olumi/wrong-id'), '')
  const wrong = run('desktop')
  assert.notEqual(wrong.status, 0)
  assert.match(wrong.stderr, /identity/i)
  rmSync(join(root, '.olumi/wrong-id'))
  put(join(root, '.olumi/skip-desktop'), '')
  assert.match(run('desktop').stderr, /main.js/)
  assert.ok(!calls().some(({ args }) => args.some(arg => /^(deploy|install:|package:)/.test(arg))))
})

test('trace detects a missing dynamic client, changed split chunk or missing client asset', t => {
  const { engine, run, calls } = fixture(t)
  const build = run('web')
  assert.equal(build.status, 0, build.stderr)
  const count = calls().length
  const dir = join(engine, 'packages/client/viewer/lib')
  for (const name of ['client.js', 'client.viewer.js', 'assets/viewer.css']) {
    const file = join(dir, name)
    const bytes = readFileSync(file)
    if (name === 'client.viewer.js') put(file, 'export const viewer = false')
    else rmSync(file)
    const result = run('trace')
    assert.notEqual(result.status, 0, name)
    assert.match(result.stderr, /client artifacts differ/)
    writeFileSync(file, bytes)
  }
  assert.equal(calls().length, count)
})

test('a client record from another engine version must not become a build receipt', t => {
  const { root, run } = fixture(t)
  put(join(root, '.olumi/wrong-version'), '')
  const result = run('web')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /client build environment differs/)
  assert.equal(existsSync(join(root, '.olumi/build.json')), false)
})

test('a new Web build cannot reuse the previous client record even for identical bytes', t => {
  const { root, run } = fixture(t)
  const first = run('web')
  assert.equal(first.status, 0, first.stderr)
  put(join(root, '.olumi/skip-client-record'), '')
  const result = run('web')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /client-build-environment\.json/)
  assert.equal(existsSync(join(root, '.olumi/build.json')), false)
})

test('verify runs runtime checks under lock after install and rejects stale or modified engines first', t => {
  const { root, engine, run } = fixture(t)
  const checked = join(root, '.olumi/runtime-tested')
  const first = run('verify')
  assert.equal(first.status, 0, first.stderr)
  assert.ok(existsSync(checked))
  rmSync(checked)
  const candidate = join(root, '.olumi/candidate.json')
  const original = json(candidate)
  put(candidate, { ...original, commit: 'wrong' })
  assert.match(run('verify').stderr, /Stale candidate/)
  assert.ok(!existsSync(checked))
  put(candidate, original)
  put(join(engine, 'package.json'), '{}')
  assert.match(run('verify').stderr, /Local engine changes/)
  assert.ok(!existsSync(checked))
})

test('verification distinguishes explicit development from a clean product and an exported snapshot', t => {
  const { root, run, calls, env } = fixture(t)
  const flag = value => execFileSync('git', ['update-index', value, 'scripts/cli.mjs'], { cwd: root, env })
  const cli = join(root, 'scripts/cli.mjs')
  const original = readFileSync(cli, 'utf8')
  flag('--skip-worktree')
  put(cli, original + '// local change\n')
  assert.match(run('verify').stderr, /uncommitted|hidden/i)
  put(cli, original)
  flag('--no-skip-worktree')
  put(join(root, 'draft'), 'not committed')
  assert.match(run('verify').stderr, /uncommitted/i)
  assert.match(run('mac').stderr, /uncommitted/i)
  const dev = run('verify', '--development')
  assert.equal(dev.status, 0, dev.stderr)
  const trace = join(root, '.olumi/build.json')
  assert.equal(json(trace).source.kind, 'development')
  assert.equal(json(trace).artifacts.desktop.appId, 'com.deepseek.harness')
  rmSync(join(root, '.git'), { recursive: true })
  const snapshot = run('verify')
  assert.equal(snapshot.status, 0, snapshot.stderr)
  assert.equal(json(trace).source.kind, 'snapshot')
  assert.match(run('mac').stderr, /clean/i)
  assert.ok(calls().some(({ args }) => args.includes('apps/desktop/tests/installer-packaging.spec.ts')))
  for (const suite of ['ui-chat/tests/chat-view.client.spec.tsx', 'agent-loop/tests/resume.spec.ts',
    'subagent/tests/activation-policy.spec.ts', 'shell-env/tests/shell-env.spec.ts']) {
    assert.ok(calls().some(({ args }) => args.some(arg => arg.endsWith(`/${suite}`))), suite)
  }
  const replay = calls().find(({ args }) => args.includes('test:snapshot'))
  assert.ok(replay?.args.includes('snapshots/session/headless.snapshot.ts'))
  assert.ok(replay.args.some(arg => arg.includes('subagent-project-directory') && arg.includes('bash-execution-env')))
  put(join(root, 'scripts/fixture.mjs'), 'changed')
  assert.match(run('trace').stderr, /changed/i)
})

test('reject redirected pnpm shims and ignored dotenv before invoking tools', t => {
  const { dir, engine, run } = fixture(t)
  const prepared = run('prepare')
  assert.equal(prepared.status, 0, prepared.stderr)
  const shim = join(engine, 'node_modules/.bin')
  mkdirSync(dirname(shim))
  symlinkSync(dir, shim)
  assert.match(run('web').stderr, /link|redirect/i)
  rmSync(shim)
  put(join(engine, '.env'), 'private')
  assert.match(run('web').stderr, /\.env/)
  assert.equal(existsSync(join(dir, 'calls')), false)
})

test('SwiftPM release aliases are reusable only for their own native target directory', t => {
  const { engine, dir, run } = fixture(t)
  assert.equal(run('prepare').status, 0)
  const cache = join(engine, 'packages/computer-use/cua-macos/native/.build/runtime-arm64')
  const target = 'arm64-apple-macosx/release'
  mkdirSync(join(cache, target), { recursive: true })
  const alias = join(cache, 'release')
  symlinkSync(target, alias)
  const result = run('desktop')
  assert.equal(result.status, 0, result.stderr)
  rmSync(alias)
  symlinkSync(dir, alias)
  assert.match(run('trace').stderr, /link/i)
  assert.match(run('desktop').stderr, /link/i)
})

test('nested output links cannot redirect writes outside the engine', t => {
  const { dir, run, engine } = fixture(t)
  const prepared = run('prepare')
  assert.equal(prepared.status, 0, prepared.stderr)
  const outside = join(dir, 'generated')
  put(outside, 'private')
  for (const [name, create] of [
    ['packages/api/session-controller/lib/typert.host.js', symlinkSync],
    ['packages/api/session-controller/lib/typert.host.js', linkSync],
    ['packages/client/viewer/lib/client.js', linkSync],
    ['packages/client/viewer/lib/assets/viewer.css', symlinkSync],
    ['.artifacts/native/bin', (_, path) => symlinkSync(dir, path)],
    ['.dsh-build/client-build-environment.json', linkSync],
  ]) {
    const output = join(engine, name)
    mkdirSync(dirname(output), { recursive: true })
    create(outside, output)
    const result = run('web')
    assert.equal(readFileSync(outside, 'utf8'), 'private', name)
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /link|redirect/i)
    rmSync(output)
  }
  assert.equal(existsSync(join(dir, 'calls')), false)
})

test('redirected packaging parents stop the build before any tool can touch external data', t => {
  const { dir, engine, run } = fixture(t)
  assert.equal(run('prepare').status, 0)
  const cache = join(engine, 'apps/desktop/.desktop-build')
  const target = `targets/mac-${process.arch}`
  const sentinel = join(dir, 'outside/dsh/keep')
  put(sentinel, 'private')
  for (const name of [`${target}/packed`, `${target}/runtime`, `${target}/local-install`, 'downloads', 'pnpm-store']) {
    const output = join(cache, name)
    mkdirSync(dirname(output), { recursive: true })
    symlinkSync(join(dir, 'outside'), output)
    const result = run(process.platform === 'darwin' ? 'mac' : 'desktop')
    assert.equal(readFileSync(sentinel, 'utf8'), 'private')
    assert.match(result.stderr, /link|redirect/i, name)
    assert.equal(existsSync(join(dir, 'calls')), false)
    rmSync(output)
  }
})

const releaseStore = root => import(pathToFileURL(join(root, 'scripts/release.mjs')))

test('an existing receipt cannot be promoted through a public release writer', async t => {
  const { root } = fixture(t)
  const store = await releaseStore(root)
  assert.equal(typeof store.beginRelease, 'undefined')
  const lock = join(root, 'engine/engine.lock.json')
  put(lock, { ...json(lock), repository: 'https://github.com/deepseek-ai/deepseek-harness.git' })
  const builder = await import(pathToFileURL(join(root, 'scripts/build.mjs')))
  assert.deepEqual(Object.keys(builder), ['build'])
  assert.throws(() => store.trustedRelease(root), /trusted release/)
})

test('protected release rejects replacement, replay, links, unsafe permissions and missing pin', async t => {
  const { root, dir } = fixture(t)
  const { trustedRelease } = await releaseStore(root)
  // Exercise the private storage transaction only in the isolated fixture.
  const lock = join(root, 'engine/engine.lock.json')
  put(lock, { ...json(lock), repository: 'https://github.com/deepseek-ai/deepseek-harness.git' })
  const harness = join(root, 'scripts/storage-test.mjs')
  put(harness, readFileSync(join(root, 'scripts/build.mjs'), 'utf8') + '\nexport { beginRelease }\n')
  const { beginRelease } = await import(pathToFileURL(harness))
  const result = { command: 'mac', source: { kind: 'clean', commit: '1'.repeat(40) }, tree: '2'.repeat(40),
    commit: '3'.repeat(40), artifacts: { mac: { digest: '4'.repeat(64) } } }
  const bytes = JSON.stringify(result)
  const missing = () => assert.throws(() => trustedRelease(root), /trusted release/)
  missing()
  const first = beginRelease(root)
  assert.throws(() => first.publish({ ...result, command: 'mac-development' }, bytes), /Unexpected release/)
  missing()
  first.publish(result, bytes)
  const original = trustedRelease(root)
  assert.equal(original.receipt, createHash('sha256').update(bytes).digest('hex'))
  const directory = join(dir, '.olumi-releases'), file = join(directory, original.checkout + '.json')
  const prior = readFileSync(file)
  const next = beginRelease(root)
  assert.deepEqual(next.previous, original)
  missing()
  next.publish(result, bytes)
  assert.notEqual(trustedRelease(root).id, original.id)
  const current = readFileSync(file)
  writeFileSync(file, prior); missing()
  writeFileSync(file, current)
  chmodSync(file, 0o644); missing(); chmodSync(file, 0o600)
  chmodSync(directory, 0o755); missing(); chmodSync(directory, 0o700)
  const other = join(dir, 'other')
  linkSync(file, other); missing(); rmSync(other)
  renameSync(file, other); missing()
  symlinkSync(other, file); missing(); rmSync(file)
  writeFileSync(file, current, { mode: 0o600 }); missing()
  renameSync(other, file)
  assert.equal(trustedRelease(root).receipt, original.receipt)
  rmSync(join(dir, 'pin-' + original.checkout)); missing()
})

test('formal cache reuse requires the exact previously pinned receipt', async t => {
  const { root, dir } = fixture(t)
  const lock = join(root, 'engine/engine.lock.json')
  put(lock, { ...json(lock), repository: 'https://github.com/deepseek-ai/deepseek-harness.git' })
  const { takePreviousBuild } = await import(pathToFileURL(join(root, 'scripts/incremental.mjs')))
  const bytes = '{"command":"mac"}\n'
  const previous = { receipt: createHash('sha256').update(bytes).digest('hex') }
  function take(data, release) {
    put(join(root, '.olumi/build.json'), data)
    return takePreviousBuild(mkdtempSync(join(dir, 'previous-')), release)
  }
  assert.deepEqual(take(bytes, { previous }), { command: 'mac' })
  assert.equal(take(bytes, {}), undefined)
  assert.equal(take(bytes + ' ', { previous }), undefined)
  assert.deepEqual(take(bytes, undefined), { command: 'mac' })
})

test('deploy:mac requires an existing macOS package and never assembles or builds one', t => {
  const { root, dir, run, engine } = fixture(t)
  const result = run('deploy', '--check')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /trusted release|macOS/i)
  assert.doesNotMatch(result.stderr, /--expected/)
  assert.equal(existsSync(engine), false)
  assert.equal(existsSync(join(dir, 'calls')), false)
  assert.equal(json(join(root, 'package.json')).scripts['deploy:mac'], 'node scripts/cli.mjs deploy')
})

test('deploy:mac checks the current continuation against a separate packaging checkout', { skip: process.platform !== 'darwin' }, async t => {
  const { root, dir, run, env } = fixture(t)
  const packaged = join(dir, 'older checkout')
  const engine = join(packaged, '.olumi/engine')
  const path = `apps/desktop/.desktop-build/targets/mac-${process.arch}/local-install/olumi.app`
  const scripts = join(engine, 'apps/desktop/scripts')
  const call = join(dir, 'command')
  put(join(scripts, 'macos-deployment-command.ts'), `
    import { writeFileSync } from 'node:fs'
    export function createDeploymentCommand() { throw Error('check must not prepare a command') }
    if (import.meta.main) writeFileSync(${JSON.stringify(call)}, 'old launcher')`)
  put(join(scripts, 'deploy-macos-local.ts'), `throw Error('obsolete continuation')`)
  put(join(scripts, 'macos-deployment-bundle.ts'), `throw Error('obsolete backup verifier')`)
  put(join(scripts, 'desktop-build-commit.mjs'), `export const checkout = new URL('../../../', import.meta.url)`)
  put(join(root, 'desktop/desktop/scripts/macos-deployment-bundle.ts'), `
    import { readFileSync } from 'node:fs'
    export { checkout } from './desktop-build-commit.mjs'
    export function inspectBundle(app) { return JSON.parse(readFileSync(app + '/identity')) }`)
  put(join(engine, '.gitignore'), 'node_modules/\n.desktop-build/\n')
  put(join(engine, 'package.json'), { type: 'module' })
  put(join(engine, 'node_modules/tsx/package.json'), { type: 'module', exports: { './esm': './esm.js' } })
  put(join(engine, 'node_modules/tsx/esm.js'), '')
  const git = (...args) => execFileSync('git', args, { cwd: engine, env, encoding: 'utf8' }).trim()
  git('init', '-q')
  const lockFile = join(root, 'engine/engine.lock.json')
  const pinned = json(lockFile)
  git('fetch', '-q', env.OLUMI_DSH_SOURCE, pinned.commit)
  git('update-ref', 'HEAD', pinned.commit)
  git('add', '.')
  git('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'test')
  const commit = git('rev-parse', 'HEAD')
  const mac = { commit, version: '1.0.0', path, digest: 'b'.repeat(64) }
  put(join(engine, path, 'identity'), mac)
  put(lockFile, { ...pinned, repository: 'https://github.com/deepseek-ai/deepseek-harness.git' })
  put(join(packaged, '.gitignore'), '.olumi/\n')
  const productGit = (...args) => execFileSync('git', args, { cwd: packaged, env, encoding: 'utf8' }).trim()
  productGit('init', '-q')
  productGit('add', '.')
  productGit('-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'package')
  const productCommit = productGit('rev-parse', 'HEAD')
  const candidate = { product: json(join(root, 'product/product.json')), engine: pinned.commit,
    commit, tree: git('rev-parse', 'HEAD^{tree}'), engineVersion: mac.version }
  put(join(packaged, '.olumi/candidate.json'), candidate)
  const file = join(packaged, '.olumi/build.json')
  const receipt = { command: 'mac', source: { kind: 'clean', commit: productCommit,
    sha256: createHash('sha256').digest('hex') }, ...candidate, artifacts: { mac } }
  put(file, receipt)
  const manual = join(root, 'scripts/manual-local.mjs')
  put(manual, `import { writeFileSync } from 'node:fs'
    export async function deployLocal({ check, source, target, product, databases, directories, inspectBundle }) {
      if (!check) writeFileSync(${JSON.stringify(call)}, JSON.stringify({ source, target, product, databases, directories, inspected: inspectBundle(source) }))
    }`)
  const check = () => run('deploy', '--check', '--from', packaged)
  assert.match(run('deploy', '--from', packaged).stderr, /--install/)
  assert.match(check().stderr, /trusted release/)
  // Seed a separate authority, not a production API for importing receipts.
  const { releaseLocation, readReleaseFile } = await releaseStore(root)
  const location = releaseLocation(packaged, true)
  writeFileSync(location.file, JSON.stringify({ format: 1, id: 'fixture', checkout: location.account,
    arch: process.arch, product: productCommit, tree: candidate.tree, commit, package: mac.digest,
    receipt: createHash('sha256').update(JSON.stringify(receipt)).digest('hex') }), { mode: 0o600 })
  put(join(dir, 'pin-' + location.account), readReleaseFile(location.file).fingerprint)
  const result = check()
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Verified .*olumi\.app/)
  assert.match(run('deploy', '--install', '--approve', mac.digest, '--from', packaged).stderr, /Unknown option/)
  assert.match(run('deploy', '--check', '--expected', 'a'.repeat(64), '--from', packaged).stderr, /Unknown option/)
  const changed = { ...mac, digest: 'd'.repeat(64) }
  put(join(engine, path, 'identity'), changed)
  assert.match(check().stderr, /Staged olumi.app changed/)
  put(file, { ...receipt, artifacts: { mac: changed } })
  assert.match(check().stderr, /expected/i)
  put(file, receipt)
  put(join(engine, path, 'identity'), mac)
  put(join(packaged, 'unreviewed'), 'change')
  assert.match(check().stderr, /checkout/)
  rmSync(join(packaged, 'unreviewed'))
  assert.equal(existsSync(call), false)
  const db = join(dir, 'extra db.sqlite')
  const request = run('deploy', '--from', packaged, '--install', '--data-dir', dir, db)
  assert.equal(request.status, 0, request.stderr)
  assert.deepEqual(json(call), { source: join(engine, path), target: { commit, version: mac.version, digest: mac.digest },
    product: productCommit, databases: [db], directories: [dir], inspected: mac })
  assert.equal(existsSync(join(packaged, '.olumi/prepare.lock')), false)
  put(manual, `throw Error('current continuation unavailable')`)
  assert.match(check().stderr, /current continuation unavailable/)
})

function changeClientProfile(engine, profile) {
  const path = join(engine, '.dsh-build/client-build-environment.json')
  const record = json(path)
  if (profile === undefined) delete record.environment.DSH_CLIENT_BUILD_PROFILE
  else record.environment.DSH_CLIENT_BUILD_PROFILE = profile
  put(path, record)
}

test('ordinary desktop trace rejects a local package client record', t => {
  const { engine, run } = fixture(t)
  const built = run('desktop')
  assert.equal(built.status, 0, built.stderr)
  changeClientProfile(engine, 'local')
  assert.match(run('trace').stderr, /client build environment differs/)
})

test('a fresh mac app with the ordinary client cannot earn a receipt', { skip: process.platform !== 'darwin' }, t => {
  const { root, run } = fixture(t)
  put(join(root, '.olumi/stage'), '')
  put(join(root, '.olumi/keep-ordinary'), '')
  const built = run('mac')
  assert.notEqual(built.status, 0)
  assert.match(built.stderr, /client build environment differs/)
  assert.equal(existsSync(join(root, '.olumi/build.json')), false)
})

test('mac packaging and trace require the local client profile', { skip: process.platform !== 'darwin' }, t => {
  const { root, engine, run, calls } = fixture(t)
  put(join(root, '.olumi/stage'), '')
  const built = run('mac')
  assert.equal(built.status, 0, built.stderr)
  const count = calls().length
  const receipt = json(join(root, '.olumi/build.json'))
  assert.equal(receipt.artifacts.client.environment.DSH_CLIENT_BUILD_PROFILE, 'local')
  assert.equal(receipt.artifacts.mac.commit, receipt.commit)
  const verified = run('trace')
  assert.equal(verified.status, 0, verified.stderr)
  changeClientProfile(engine, undefined)
  assert.match(run('trace').stderr, /client build environment differs/)
  assert.equal(calls().length, count)
})

test('changing the native compiler invalidates identical source inputs', { skip: process.platform === 'win32' }, t => {
  const { dir, run, calls } = fixture(t)
  const cc = join(dir, 'cc')
  for (const version of ['one', 'two']) {
    writeFileSync(cc, `#!/bin/sh\necho ${version}\n`, { mode: 0o755 })
    const built = run('web', '--incremental')
    assert.equal(built.status, 0, built.stderr)
  }
  assert.equal(calls().filter(c => c.args[1] === 'build:artifacts').length, 2)
})

test('mac app is bound to its own checkout and the compiler used for desktop addons', { skip: process.platform !== 'darwin' }, t => {
  const { dir, root, env, run } = fixture(t)
  const compiler = join(dir, 'clang++')
  put(join(root, '.olumi/stage'), '')
  writeFileSync(compiler, '#!/bin/sh\necho one\n', { mode: 0o755 })
  const first = run('mac')
  assert.equal(first.status, 0, first.stderr)
  const copy = join(dir, 'relocated')
  cpSync(root, copy, { recursive: true, verbatimSymlinks: true })
  const moved = spawnSync(process.execPath, ['scripts/cli.mjs', 'mac'], { cwd: copy, env, encoding: 'utf8' })
  assert.equal(moved.status, 0, moved.stderr)
  assert.match(moved.stdout, /rebuild: artifacts/)
  writeFileSync(compiler, '#!/bin/sh\necho two\n')
  const changed = run('mac')
  assert.equal(changed.status, 0, changed.stderr)
  assert.match(changed.stdout, /rebuild: artifacts/)
})

test('a compiler switch during checks cannot relabel reused output', { skip: process.platform === 'win32' }, t => {
  const { root, dir, run, calls } = fixture(t)
  writeFileSync(join(dir, 'cc'), '#!/bin/sh\necho one\n', { mode: 0o755 })
  assert.equal(run('web').status, 0)
  put(join(root, '.olumi/switch-cc'), '')
  const hit = run('web', '--incremental')
  assert.match(hit.stdout, /reuse: artifacts/)
  assert.match(hit.stderr, /toolchain changed/i)
  assert.notEqual(hit.status, 0)
  assert.notEqual(run('trace').status, 0)
  assert.equal(run('web', '--incremental').status, 0)
  assert.equal(calls().filter(c => c.args[1] === 'build:artifacts').length, 2)
})

test('changes to runtime builder sources cannot reuse native or packaged outputs', t => {
  const { root, calls, run } = fixture(t)
  const from = 'modules/helper.ts'
  put(join(root, 'engine/overlay.json'), { patches: [], files: [
    { from, to: 'packages/skill/tool-workspace-dependencies/src/index.ts' },
  ] })
  for (const version of [1, 2]) {
    put(join(root, from), `export const version = ${version}`)
    assert.equal(run('refresh').status, 0)
    assert.equal(run('web', '--incremental').status, 0)
  }
  assert.equal(calls().at(-1).env.OLUMI_REUSE_NATIVE, undefined)
})

test('deployment and backup changes refresh the source receipt without rebuilding the app',
  { skip: process.platform !== 'darwin' }, t => {
    const { root, run, calls } = fixture(t)
    put(join(root, '.olumi/stage'), '')
    const pack = () => {
      const result = run('mac', '--development')
      assert.equal(result.status, 0, result.stderr)
      return result.stdout
    }
    pack()
    const receipt = () => json(join(root, '.olumi/build.json'))
    const before = receipt()
    put(join(root, 'scripts/backup-copy.py'), '# changed')
    put(join(root, 'scripts/deploy.mjs'), '// changed')
    assert.notEqual(run('trace').status, 0)
    assert.match(pack(), /reuse: staged app/)
    assert.notEqual(receipt().source.sha256, before.source.sha256)
    assert.deepEqual(receipt().artifacts, before.artifacts)
    assert.equal(run('trace').status, 0)
    put(join(root, 'scripts/build.mjs'), readFileSync(join(root, 'scripts/build.mjs'), 'utf8') + '// changed\n')
    assert.match(pack(), /rebuild: artifacts/)
    assert.equal(calls().filter(c => c.args[1] === 'package:desktop:mac:local').length, 2)
  })

test('mac defaults to a verified staged app, refuses a mixed mode and supports a forced rebuild',
  { skip: process.platform !== 'darwin' }, t => {
    const { root, engine, calls, run } = fixture(t)
    put(join(root, '.olumi/stage'), '')
    const pack = (...args) => {
      const result = run('mac', ...args)
      assert.equal(result.status, 0, result.stderr)
      return result.stdout
    }
    const count = name => calls().filter(c => c.args[1] === name).length
    pack()
    assert.match(pack(), /reuse: staged app/)
    assert.match(pack('--incremental'), /reuse: staged app/)
    assert.equal(count('package:desktop:mac:local'), 1)
    assert.equal(count('build:check'), 1)
    assert.match(run('mac', '--full', '--incremental').stderr, /Unexpected arguments/)
    assert.match(run('mac', '--full', '--full').stderr, /Unexpected arguments/)
    const app = join(engine, json(join(root, '.olumi/build.json')).artifacts.mac.path)
    put(join(app, 'Contents/Resources/icon.png'), 'changed')
    assert.doesNotMatch(pack(), /reuse: staged app/)
    assert.equal(count('package:desktop:mac:local'), 2)
    assert.match(pack('--full'), /rebuild: artifacts/)
    assert.equal(count('build:artifacts'), 2)
    assert.equal(count('package:desktop:mac:local'), 3)
    assert.equal(run('trace').status, 0)
    assert.doesNotMatch(pack('--development'), /reuse: staged app/)
    assert.equal(count('package:desktop:mac:local'), 4)
    put(join(engine, 'apps/web/dist/index.html'), 'broken')
    assert.match(pack('--development'), /rebuild: artifacts/)
    assert.equal(count('package:desktop:mac:local'), 5)
  })

test('unused installer store changes neither invalidate the app nor become trusted cache inputs',
  { skip: process.platform !== 'darwin' }, t => {
    const { root, engine, run } = fixture(t)
    put(join(root, '.olumi/stage'), '')
    const cache = join(engine, 'apps/desktop/.desktop-build')
    const store = join(cache, 'pnpm-store/v11')
    const receipt = join(root, '.olumi/build.json')
    const first = run('mac')
    assert.equal(first.status, 0, first.stderr)
    const prior = json(receipt).cache.store
    put(join(store, 'files/entry'), 'bad')
    for (const remove of [false, true]) {
      if (remove) rmSync(join(store, 'index.db'))
      assert.match(run('mac').stdout, /reuse: staged app/)
      assert.equal(json(receipt).cache.store, prior)
      const trace = run('trace')
      assert.equal(trace.status, 0, trace.stderr)
    }
    put(join(store, 'index.db'), 'index')
    put(join(cache, `targets/mac-${process.arch}/packed/dsh/a.tgz`), 'changed')
    const rebuilt = run('mac')
    assert.equal(rebuilt.status, 0, rebuilt.stderr)
    assert.doesNotMatch(rebuilt.stdout, /reuse: pnpm store/)
  })

test('non-packaging plugin declarations retain the existing native reuse policy', t => {
  const { root, run, calls } = fixture(t)
  const from = 'plugins/models/src/css-modules.d.ts'
  put(join(root, 'engine/overlay.json'), { patches: [], files: [{ from, to: 'packages/client/olumi-models/src/css-modules.d.ts' }] })
  for (const value of [1, 2]) {
    put(join(root, from), `export declare const n: ${value}`)
    assert.equal(run('refresh').status, 0)
    assert.equal(run('web', '--incremental').status, 0)
  }
  assert.equal(calls().at(-1).env.OLUMI_REUSE_NATIVE, '1')
})

test('new module reuse does not change Web native build policy', t => {
  const { root, run, calls } = fixture(t)
  const from = 'modules/conversation/client/input/editor/line-breaks.ts'
  put(join(root, 'engine/overlay.json'), { patches: [], files: [{ from, to: 'packages/client/ui-conversation/src/client/input/editor/line-breaks.ts' }] })
  for (const value of [1, 2]) {
    put(join(root, from), `export const n = ${value}`)
    assert.equal(run('refresh').status, 0)
    assert.equal(run('web', '--incremental').status, 0)
  }
  assert.equal(calls().at(-1).env.OLUMI_REUSE_NATIVE, undefined)
})

test('module commits reuse materialized DSH only while both its files and package archives match',
  { skip: process.platform !== 'darwin' }, t => {
    const { root, engine, run, calls } = fixture(t)
    const target = join(engine, `apps/desktop/.desktop-build/targets/mac-${process.arch}`)
    put(join(root, '.olumi/stage'), '')
    const from = 'modules/workspace/client/section-order.ts'
    const files = [{ from, to: 'packages/client/ui-workspace/src/client/section-order.ts' }]
    put(join(root, 'engine/overlay.json'), { patches: [], files })
    const pack = version => {
      put(join(root, from), `export const version = ${version}`)
      const refreshed = run('refresh')
      assert.equal(refreshed.status, 0, refreshed.stderr)
      const result = run('mac', '--development')
      assert.equal(result.status, 0, result.stderr)
      assert.equal(calls().at(-1).args[1], 'package:desktop:mac:local')
      return calls().at(-1).env
    }
    assert.equal(pack(1).OLUMI_REUSE_DSH, undefined)
    const hit = pack(2)
    assert.equal(hit.OLUMI_REUSE_PACKAGES, '1')
    assert.equal(hit.OLUMI_REUSE_DSH, '1')
    assert.equal(existsSync(join(target, 'olumi-base')), false)
    for (const [i, name] of ['dsh/node_modules/a/main.js', 'packed/dsh/a.tgz', 'olumi-archives.json'].entries()) {
      put(join(target, name), 'corrupt')
      const partial = pack(3 + i)
      assert.equal(partial.OLUMI_REUSE_DSH, undefined)
      assert.equal(partial.OLUMI_REUSE_PACKAGES, '1')
    }
    const entry = join(target, 'dsh/node_modules/a/main.js')
    rmSync(entry)
    symlinkSync(join(root, 'package.json'), entry)
    assert.match(run('mac', '--development').stderr, /link|redirect/i)
    assert.equal(existsSync(join(root, '.olumi/build.json')), false)
  })

test('local source edits reuse native and package inputs but refresh the client and never authorize deployment',
  { skip: process.platform !== 'darwin' }, t => {
    const { root, engine, calls, run } = fixture(t)
    const from = 'plugins/search/src/index.ts'
    const files = [{ from, to: 'packages/fs/olumi-search/src/index.ts' }]
    const change = text => {
      put(join(root, from), text)
      put(join(root, 'engine/overlay.json'), { patches: [], files })
      const refreshed = run('refresh')
      assert.equal(refreshed.status, 0, refreshed.stderr)
    }
    const pack = () => {
      const result = run('mac', '--development', '--incremental')
      assert.equal(result.status, 0, result.stderr)
      assert.equal(run('trace').status, 0)
      return calls().at(-1).env
    }
    put(join(root, '.olumi/stage'), '')
    change('export const version = 1')
    assert.equal(pack().OLUMI_REUSE_PACKAGES, undefined)
    const prior = calls().filter(c => c.args[1] === 'package:desktop:mac:local').length
    pack()
    assert.equal(calls().filter(c => c.args[1] === 'package:desktop:mac:local').length, prior)
    put(join(root, '.olumi/edited'), '')
    change('export const version = 2')
    const reused = pack()
    assert.equal(reused.OLUMI_REUSE_PACKAGES, '1')
    assert.equal(reused.OLUMI_REUSE_NATIVE, '1')
    assert.deepEqual(readdirSync(join(engine, 'packages/core/tools/lib')), ['shared-new.js'])
    assert.equal(calls().filter(c => c.args[1] === 'build:artifacts').length, 2)
    assert.match(run('deploy', '--check').stderr, /trusted release/)
    assert.match(run('mac', '--incremental').stderr, /Uncommitted/)
    const target = join(engine, `apps/desktop/.desktop-build/targets/mac-${process.arch}`)
    put(join(target, 'packed/vendor/member.tgz'), 'bad')
    assert.equal(pack().OLUMI_REUSE_PACKAGES, undefined)
    files.push({ from: 'product/dep', to: 'packages/fs/olumi-search/package.json' })
    put(join(root, 'product/dep'), '{}')
    change('export const version = 3')
    const fresh = pack()
    assert.equal(fresh.OLUMI_REUSE_PACKAGES, undefined)
    assert.equal(fresh.OLUMI_REUSE_NATIVE, undefined)
  })

test('unsigned packaging cannot succeed without a fresh staged app and never installs it', t => {
  const { root, run, calls, engine } = fixture(t)
  assert.equal(run('prepare').status, 0)
  const cache = join(engine, 'apps/desktop/.desktop-build')
  const previous = `targets/mac-${process.arch}/local-install/olumi.app/Contents/Info.plist`
  put(join(cache, previous), 'previous app')
  const result = run('mac')
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /olumi\.app|requires macOS/)
  if (process.platform === 'darwin') {
    assert.deepEqual(calls().at(-1).args, ['run', 'package:desktop:mac:local'])
    const backups = readdirSync(join(root, '.olumi')).filter(name => name.startsWith('previous-package-'))
    assert.equal(backups.length, 1)
    assert.equal(readFileSync(join(root, '.olumi', backups[0], 'cache', previous), 'utf8'), 'previous app')
    assert.equal(existsSync(join(cache, previous)), false)
  }
  assert.equal(existsSync(join(root, '.olumi/build.json')), false)
})
