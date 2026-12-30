import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'

const workspace = 'packages/client/ui-workspace'
const versionPackages = ['packages/client/modules', 'packages/client/ui-sidebar']
const profileArgs = ['--profile', 'local', '--stage-dsh-docs']

async function fixture(t, packages) {
  const dir = mkdtempDisposableSync(join(realpathSync(tmpdir()), 'olumi-compile-'))
  t.after(() => dir.remove())
  for (const name of ['scripts/engine.mjs', 'scripts/downloads.mjs', 'scripts/compile-delta.mjs', 'package.json', 'product/product.json',
    'engine/overlay.json', 'engine/engine.lock.json']) {
    cpSync(join(import.meta.dirname, '..', name), join(dir.path, name))
  }
  const root = join(dir.path, '.olumi/engine')
  const put = (name, data = 'old') => {
    mkdirSync(dirname(join(root, name)), { recursive: true })
    writeFileSync(join(root, name), data)
  }
  const exists = name => existsSync(join(root, name))
  put('apps/web/dist/assets/old.js')
  put('packages/core/tools/lib/shared-still-used.js')
  execFileSync('git', ['init', '-q'], { cwd: root })
  for (const pkg of packages) {
    for (const out of ['types/index.js', 'tsconfig.tsbuildinfo', 'index.js', 'shared-old.js', 'client.js']) put(`${pkg}/lib/${out}`)
  }
  const { compileDelta } = await import(join(dir.path, 'scripts/compile-delta.mjs'))
  const env = { HOME: dir.path }
  const run = (...args) => {
    assert.deepEqual(args, ['run', 'build:artifacts', ...profileArgs])
    assert.equal(env.OLUMI_REUSE_NATIVE, '1')
    assert.equal(exists('apps/web/dist/assets/old.js'), false)
    assert.ok(exists('packages/core/tools/lib/shared-still-used.js'))
    for (const pkg of packages) assert.equal(exists(`${pkg}/lib`), false, pkg)
    put('apps/web/dist/index.html', 'new')
    put('.dsh-build/client-build-environment.json', JSON.stringify({ environment: { DSH_CLIENT_COMMIT_HASH: 'abcdef0' } }))
    for (const pkg of env.OLUMI_CLIENT_BUNDLES.split(',')) {
      for (const out of ['types/index.js', 'types/client/index.js', 'index.js', 'client.js', 'client.js.map']) put(`${pkg}/lib/${out}`, 'abcdef0')
    }
    for (const pkg of env.OLUMI_HOST_BUNDLES?.split(',') ?? []) {
      for (const out of ['types/index.js', 'index.js']) put(`${pkg}/lib/${out}`, 'new')
      if (pkg === 'packages/subagent/tool-subagent') put(`${pkg}/lib/model-selection-settings.js`, 'new')
      if (['packages/api/settings-controller', 'packages/subagent/subagent'].includes(pkg)) {
        for (const out of ['typert.host.js', 'typert.remote-client.js']) put(`${pkg}/lib/${out}`, 'new')
      }
    }
  }
  return { compileDelta, env, run, put, exists, root }
}

test('workspace edit rebuilds both version consumers and Web without old TypeScript or split chunks', async t => {
  const { compileDelta, env, run, root } = await fixture(t, [...versionPackages, workspace])
  const changed = [`${workspace}/src/client/browse.ts`, `${workspace}/src/client/rows/BrowseSections.tsx`]
  assert.ok(compileDelta({ changed, env, profileArgs, run: (...args) => {
    assert.deepEqual(env.OLUMI_CLIENT_BUNDLES.split(',').sort(), [...versionPackages, workspace].sort())
    assert.equal(env.OLUMI_HOST_BUNDLES, undefined)
    run(...args)
  } }))
  assert.deepEqual(Object.keys(env), ['HOME'])
  assert.equal(readFileSync(join(root, workspace, 'lib/client.js'), 'utf8'), 'abcdef0')
})

test('Host edits refresh the affected packages and both faces of the generated Remote consumer', async t => {
  const host = ['packages/api/settings-controller', 'packages/subagent/subagent', 'packages/subagent/tool-subagent', 'packages/fs/olumi-search']
  const remotes = 'packages/api/remotes'
  const plugin = 'packages/client/olumi-agents'
  const { compileDelta, env, run } = await fixture(t, [...host, ...versionPackages, plugin, remotes])
  const changed = [`${host[0]}/src/authorization.ts`, `${host[1]}/src/role.ts`, `${host[2]}/src/role-selection.ts`,
    `${host[3]}/src/arguments.ts`, `${plugin}/src/client/SubagentRoleFields.tsx`]
  assert.ok(compileDelta({ changed, env, profileArgs, run: (...args) => {
    assert.deepEqual(env.OLUMI_HOST_BUNDLES.split(',').sort(), [...host, remotes].sort())
    assert.deepEqual(env.OLUMI_CLIENT_BUNDLES.split(',').sort(), [...versionPackages, remotes, plugin].sort())
    run(...args)
  } }))
  assert.deepEqual(Object.keys(env), ['HOME'])
})

test('a client plugin root is built with its client and Node entry points', async t => {
  const pkg = 'packages/client/olumi-models'
  const { compileDelta, env, run } = await fixture(t, [...versionPackages, pkg])
  assert.ok(compileDelta({ changed: [`${pkg}/src/index.ts`], env, profileArgs, run }))
})

test('a plugin introduced as a commit consumer on a previous revision cannot keep a stale bundle', async t => {
  const pkg = 'packages/client/olumi-agents'
  const { compileDelta, env, run, root, put } = await fixture(t, [...versionPackages, workspace, pkg])
  const path = `${pkg}/src/client/SubagentRoleFields.tsx`
  put(path, 'export const revision = process.env.DSH_CLIENT_COMMIT_HASH')
  execFileSync('git', ['add', path], { cwd: root })
  assert.ok(compileDelta({ changed: [`${workspace}/src/client/browse.ts`], env, profileArgs, run }))
  assert.equal(readFileSync(join(root, pkg, 'lib/client.js'), 'utf8'), 'abcdef0')
})

test('a stale embedded commit fails closed even when the client record is fresh', async t => {
  const { compileDelta, env, run, put } = await fixture(t, [...versionPackages, workspace])
  const changed = [`${workspace}/src/client/section-order.ts`]
  assert.throws(() => compileDelta({ changed, env, profileArgs, run: (...args) => {
    run(...args)
    put('packages/client/modules/lib/index.js', 'stale')
  } }), /modules\/lib\/index.js/)
  assert.deepEqual(Object.keys(env), ['HOME'])
})

test('unknown upstream changes fall back before touching outputs or build flags', async t => {
  const { compileDelta, env, exists } = await fixture(t, [...versionPackages, workspace])
  const changed = [`${workspace}/src/client/browse.ts`, `${workspace}/src/client/index.ts`]
  assert.equal(compileDelta({ changed, env, profileArgs, run: () => assert.fail('unexpected compile') }), false)
  assert.ok(exists(`${workspace}/lib/shared-old.js`))
  assert.ok(exists('apps/web/dist/assets/old.js'))
  assert.deepEqual(Object.keys(env), ['HOME'])
})

test('a missing output is a clean miss, but a redirected one is an error', async t => {
  const { compileDelta, env, root, exists } = await fixture(t, versionPackages)
  const changed = [`${workspace}/src/client/dock-unread.ts`]
  const compile = () => compileDelta({ changed, env, profileArgs, run: () => assert.fail('unexpected compile') })
  assert.equal(compile(), false)
  mkdirSync(join(root, workspace), { recursive: true })
  symlinkSync('../modules/lib', join(root, workspace, 'lib'))
  assert.throws(compile, /Invalid build output/)
  assert.ok(exists('packages/client/modules/lib/index.js'))
  assert.ok(exists('apps/web/dist/assets/old.js'))
})

test('a compiler failure propagates and does not leak scope to other commands', async t => {
  const plugin = 'packages/client/olumi-workspace'
  const { compileDelta, env } = await fixture(t, [...versionPackages, plugin])
  const changed = [`${plugin}/src/client/task-days.ts`]
  const run = () => { throw Error('compile failed') }
  assert.throws(() => compileDelta({ changed, env, run, profileArgs }), /compile failed/)
  assert.deepEqual(Object.keys(env), ['HOME'])
})
