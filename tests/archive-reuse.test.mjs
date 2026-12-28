import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { localArchives } from '../desktop/archive-reuse.ts'

function put(path, bytes) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
}

function workspace(t, overrides = {}) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'ar-workspace-'))
  t.after(() => dir.remove())
  const root = realpathSync(dir.path)
  const target = join(root, `apps/desktop/.desktop-build/targets/mac-${process.arch}`)
  const out = join(target, 'packed/dsh')
  const base = join(target, 'olumi-base')
  const paths = {
    cli: 'docs/upgrade-guide/README.md', web: 'dist/assets/app.js', version: 'lib/index.js',
    plugin: 'src/index.ts', dependent: 'lib/types/index.d.ts', native: 'native/bin/runner', stable: 'lib/index.js',
  }
  const members = Object.keys(paths).map(name => {
    const directory = `packages/group/${name}`
    const manifest = { name, version: '1.0.0', files: ['src', 'lib/**/*.js', 'lib/types/*.d.ts', 'docs', 'dist', 'native/bin'] }
    Object.assign(manifest, overrides[name])
    put(join(root, directory, 'package.json'), JSON.stringify(manifest))
    put(join(root, directory, paths[name]), 'first')
    return { name, directory, manifest }
  })
  const env = { DSH_DESKTOP_UNSIGNED: '1', DSH_DESKTOP_BUILD_COMMIT: 'a'.repeat(40), OLUMI_LOCAL_BUILD: 'a'.repeat(40) }
  const privatePackages = { 'apps/desktop-host': 'desktop-host', 'packages/fs/olumi-search': 'olumi-search' }
  for (const [directory, name] of Object.entries(privatePackages)) {
    const files = name === 'desktop-host' ? ['lib/index.js', 'lib/cli.js', 'cordis.patch.yml'] : ['lib/index.js', 'src']
    put(join(root, directory, 'package.json'), JSON.stringify({ name: `@deepseek-ai/dsh-${name}`, version: '1.0.0', private: true, files }))
    put(join(root, directory, 'lib/index.js'), 'first')
  }
  function privateStage(environment, generation) {
    const cache = localArchives(root, out, environment, 'private')
    const rebuilt = []
    for (const [directory, name] of Object.entries(privatePackages)) {
      if (cache?.restorePrivate(directory)) continue
      rebuilt.push(name)
      put(join(out, `deepseek-ai-dsh-${name}-1.0.0.tgz`), generation)
    }
    cache?.finish()
    return rebuilt
  }
  function stage(environment, generation) {
    mkdirSync(out, { recursive: true })
    environment.OLUMI_ARCHIVE_RUN = generation
    const cache = localArchives(root, out, environment)
    const rebuilt = []
    for (const member of members) {
      const file = `${member.name}.tgz`
      if (cache?.restore(member, file)) continue
      rebuilt.push(member.name)
      put(join(out, file), generation)
    }
    cache?.finish()
    return rebuilt
  }
  stage(env, '1')
  privateStage(env, '1')
  put(join(out, 'private.tgz'), 'private')
  mkdirSync(base)
  renameSync(out, join(base, 'archives'))
  renameSync(join(target, 'olumi-archives.json'), join(base, 'index.json'))
  return { root, out, base, members, paths, env: { ...env, OLUMI_REUSE_DSH: '1' }, stage, privateStage }
}

test('private Host and search reuse their own validated archives after the public stage', t => {
  const { out, env, stage, privateStage } = workspace(t)
  assert.deepEqual(stage(env, '2'), [])
  assert.deepEqual(privateStage(env, '2'), [])
  for (const name of ['desktop-host', 'olumi-search']) {
    assert.equal(readFileSync(join(out, `deepseek-ai-dsh-${name}-1.0.0.tgz`), 'utf8'), '1')
  }
})

test('a private search source edit rebuilds only search', t => {
  const { root, env, stage, privateStage } = workspace(t)
  put(join(root, 'packages/fs/olumi-search/src/index.ts'), 'changed')
  stage(env, '2')
  assert.deepEqual(privateStage(env, '2'), ['olumi-search'])
})

test('a changed Host payload and a damaged search archive cannot be reused', t => {
  const { root, base, env, stage, privateStage } = workspace(t)
  put(join(root, 'apps/desktop-host/lib/index.js'), 'other')
  put(join(base, 'archives/deepseek-ai-dsh-olumi-search-1.0.0.tgz'), 'tampered')
  stage(env, '2')
  assert.deepEqual(privateStage(env, '2'), ['desktop-host', 'olumi-search'])
})

test('a missing or stale public run cannot skip private stages even if valid old archives exist', t => {
  const { root, out, env, stage } = workspace(t)
  assert.equal(localArchives(root, out, env, 'private'), undefined)
  stage(env, '2')
  assert.equal(localArchives(root, out, { ...env, OLUMI_ARCHIVE_RUN: '3' }, 'private'), undefined)
  assert.ok(localArchives(root, out, env, 'private'))
  assert.equal(localArchives(root, out, env, 'private'), undefined)
})

test('only unchanged public packages survive changes to sources and generated payloads', t => {
  const { root, out, members, paths, env, stage } = workspace(t)
  env.OLUMI_LOCAL_BUILD = env.DSH_DESKTOP_BUILD_COMMIT = 'b'.repeat(40)
  for (const { directory, name } of members) {
    if (name !== 'stable') put(join(root, directory, paths[name]), 'other')
  }
  assert.deepEqual(stage(env, '2'), ['cli', 'web', 'version', 'plugin', 'dependent', 'native'])
  assert.equal(readFileSync(join(out, 'stable.tgz'), 'utf8'), '1')
  assert.equal(readFileSync(join(out, 'version.tgz'), 'utf8'), '2')
  assert.ok(!readdirSync(out).includes('private.tgz'))
})

test('a damaged or absent archive is rebuilt instead of copied', t => {
  const { base, out, env, stage } = workspace(t)
  put(join(base, 'archives/plugin.tgz'), 'x')
  renameSync(join(base, 'archives/web.tgz'), join(base, 'removed.tgz'))
  assert.deepEqual(stage(env, '2'), ['web', 'plugin'])
  assert.equal(readFileSync(join(out, 'plugin.tgz'), 'utf8'), '2')
  assert.equal(readFileSync(join(base, 'archives/plugin.tgz'), 'utf8'), 'x')
})

test('a malformed index falls back to all public members', t => {
  const { base, env, members, stage } = workspace(t)
  put(join(base, 'index.json'), '{')
  assert.deepEqual(stage(env, '2'), members.map(member => member.name))
})

test('ordinary unsigned, signed, wrong-commit and non-Mac packing never consult the staged base', t => {
  const { root, out, env } = workspace(t)
  assert.equal(localArchives(root, out, { ...env, OLUMI_LOCAL_BUILD: undefined }), undefined)
  assert.equal(localArchives(root, out, { ...env, DSH_DESKTOP_UNSIGNED: '0' }), undefined)
  assert.equal(localArchives(root, out, { ...env, DSH_DESKTOP_BUILD_COMMIT: 'b'.repeat(40) }), undefined)
  assert.equal(localArchives(root, out.replace(`mac-${process.arch}`, 'linux-x64'), env), undefined)
})

test('file additions, removals and executable bits count, but compiler bookkeeping outside files does not', t => {
  const { root, env, stage } = workspace(t)
  const packages = join(root, 'packages/group')
  put(join(packages, 'plugin/src/added.ts'), 'new')
  renameSync(join(packages, 'web/dist/assets/app.js'), join(root, 'old.js'))
  chmodSync(join(packages, 'native/native/bin/runner'), 0o755)
  put(join(packages, 'stable/lib/types/tsconfig.tsbuildinfo'), 'unpublished')
  assert.deepEqual(stage(env, '2'), ['web', 'plugin', 'native'])
})

test('a redirected archive cannot supply bytes even when the target digest matches', t => {
  const { base, env, stage } = workspace(t)
  const file = join(base, 'archives/plugin.tgz')
  renameSync(file, join(base, 'redirect.tgz'))
  symlinkSync('../redirect.tgz', file)
  assert.throws(() => stage(env, '2'), /Unexpected archive path/)
})

test('nonstandard package inputs stay on the ordinary pack path', t => {
  const { env, stage } = workspace(t, {
    web: { files: ['{dist,src}/**'] },
    plugin: { scripts: { prepack: 'generate' } },
    dependent: { bundledDependencies: ['third-party'] },
    native: { publishConfig: { directory: 'build' } },
  })
  assert.deepEqual(stage(env, '2'), ['web', 'plugin', 'dependent', 'native'])
})
