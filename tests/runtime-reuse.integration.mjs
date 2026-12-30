import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createRequire } from 'node:module'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { requireIntegration, rev } from '../scripts/engine.mjs'

// verify runs this suite only after assembly and installation, under its lock.
requireIntegration(rev('HEAD'))
const desktop = new URL('../.olumi/engine/apps/desktop/', import.meta.url)
const { reuseDshRuntime } = await import(new URL('scripts/runtime-reuse.ts', desktop))
const { writeDesktopRuntime, verifyDesktopRuntime } = await import(new URL('src/runtime-tree.ts', desktop))
const { create } = await import(new URL('../../node_modules/tar/dist/esm/index.js', desktop))
const release = { schemaVersion: 1, version: '1.0.0', hostProtocolVersion: 5, nodeVersion: '24.22.3', pnpmVersion: '11.28.5' }
const target = { platform: 'darwin', arch: 'arm64' }
const cli = '@deepseek-ai/dsh'
const host = '@deepseek-ai/dsh-desktop-host'

test('seed only intact locked registry packages into the private desktop store', async t => {
  const { seedRegistryStore } = await import(new URL('scripts/registry-store.ts', desktop))
  const { Packr } = createRequire(new URL('package.json', desktop))('msgpackr')
  const codec = new Packr({ useRecords: true, moreTypes: true })
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'olumi-store-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const shared = join(root, 'shared'), local = join(root, 'local')
  const index = base => join(base, 'v11/index.db')
  for (const base of [shared, local]) {
    mkdirSync(join(base, 'v11/files'), { recursive: true })
    const db = new DatabaseSync(index(base))
    db.exec('CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID')
    db.close()
  }
  const packages = {}
  const db = new DatabaseSync(index(shared))
  for (const name of ['ok', 'old', 'bad', 'linked', 'local', 'wrong', 'incomplete']) {
    const integrity = `sha512-${createHash('sha512').update(name).digest('base64')}`
    const digest = createHash('sha512').update(name).digest('hex')
    const path = join(shared, 'v11/files', digest.slice(0, 2), digest.slice(2) + '-exec')
    put(path, name === 'bad' ? 'corrupt' : name, 0o755)
    if (name === 'linked') {
      renameSync(path, join(root, name))
      symlinkSync(join(root, name), path)
    }
    const files = new Map([['bin', { digest, mode: 0o755, size: name.length }]])
    const manifest = { name, version: '1.0.0' }
    if (name !== 'incomplete') {
      const body = JSON.stringify(manifest)
      const hash = createHash('sha512').update(body).digest('hex')
      put(join(shared, 'v11/files', hash.slice(0, 2), hash.slice(2)), body)
      files.set('package.json', { digest: hash, mode: 0o644, size: body.length })
    }
    const data = codec.pack({ algo: 'sha512', manifest, files, requiresBuild: false, sideEffects: { old: {} } })
    db.prepare('INSERT INTO package_index VALUES (?, ?)').run(`${integrity}\t${name}@1.0.0`, data)
    const resolution = { integrity }
    if (name === 'local') resolution.tarball = 'file:desktop-packages/local.tgz'
    if (name === 'wrong') resolution.integrity = `sha512-${Buffer.alloc(64).toString('base64')}`
    packages[`${name}@${name === 'old' ? '2.0.0' : '1.0.0'}`] = { resolution }
  }
  db.close()
  const before = readFileSync(index(shared))
  const lock = JSON.stringify({ packages })
  assert.equal(seedRegistryStore(shared, local, lock), 1)
  const output = new DatabaseSync(index(local), { readOnly: true })
  const seeded = output.prepare('SELECT key, data FROM package_index').all()
  assert.deepEqual(seeded.map(r => r.key.split('\t')[1]), ['ok@1.0.0'])
  assert.equal(codec.unpack(seeded[0].data).sideEffects, undefined)
  output.close()
  const hash = createHash('sha512').update('ok').digest('hex')
  const path = join('v11/files', hash.slice(0, 2), hash.slice(2) + '-exec')
  assert.equal(readFileSync(join(local, path), 'utf8'), 'ok')
  assert.notEqual(statSync(join(local, path)).ino, statSync(join(shared, path)).ino)
  assert.deepEqual(readFileSync(index(shared)), before)
  assert.equal(seedRegistryStore(join(root, 'absent'), local, lock), 0)
})

function put(path, body, mode = 0o644) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof body === 'object' ? JSON.stringify(body) : body, { mode })
}

async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'olumi-runtime-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const base = join(root, 'olumi-base')
  const previous = join(base, 'dsh')
  const paths = { root, dsh: join(root, 'dsh'), packageSet: join(root, 'package-set'),
    packedVendor: join(root, 'packed/vendor'), packedLandlock: join(root, 'packed/landlock') }
  const packages = []
  function pack(name, files, manifest = {}) {
    const input = mkdtempSync(join(root, 'pack-'))
    const file = `${name.slice(1).replace('/', '-')}-1.0.0.tgz`
    const old = !packages.some(record => record.name === name)
    const destination = old ? join(base, 'archives', file) : join(paths.packageSet, 'desktop-packages', file)
    mkdirSync(dirname(destination), { recursive: true })
    put(join(input, 'package/package.json'), { name, version: release.version, scripts: { test: 'test' }, ...manifest })
    for (const [path, body] of Object.entries(files)) put(join(input, 'package', path), body, path === 'lib/bin.js' ? 0o755 : 0o644)
    create({ sync: true, cwd: input, file: destination, gzip: true, portable: true, noMtime: true }, ['package'])
    if (old) {
      put(join(previous, 'node_modules', name, 'package.json'), { name, version: release.version })
      for (const [path, body] of Object.entries(files)) put(join(previous, 'node_modules', name, path), body)
      packages.push({ name, file, version: release.version })
    } else {
      const content = readFileSync(destination)
      Object.assign(packages.find(record => record.name === name), {
        bytes: content.length, integrity: `sha512-${createHash('sha512').update(content).digest('base64')}`,
      })
    }
  }
  const binary = { bin: { dsh: 'lib/bin.js' } }
  pack(cli, { 'lib/old.js': 'obsolete', 'lib/bin.js': 'old' }, binary)
  pack(host, { 'lib/index.js': 'unchanged' })
  pack(cli, { 'lib/bin.js': 'new', 'lib/bin.js.map': 'debug', 'lib/types.d.ts': 'types', 'src/main.ts': 'source' }, binary)
  pack(host, { 'lib/index.js': 'unchanged' })
  put(join(previous, 'node_modules/addon/native.node'), 'native')
  const run = (names = packages.map(entry => entry.name), afterCopy = () => {}) => {
    packages.sort((a, b) => a.name.localeCompare(b.name))
    put(join(previous, 'package.json'), { dependencies: Object.fromEntries(names.map(name => [name, release.version])) })
    writeDesktopRuntime(previous, release, names, target)
    put(join(paths.packageSet, 'desktop-packages.json'), { schemaVersion: 1, packages })
    afterCopy()
    return reuseDshRuntime(paths, release, target)
  }
  return { previous, paths, pack, run, verify: () => verifyDesktopRuntime(paths.dsh, release.version, target) }
}

test('replace published files, filter debug output and reseal without reinstalling native dependencies', async t => {
  const { previous, paths, run, verify } = await fixture(t)
  const mask = process.umask(0o077)
  t.after(() => process.umask(mask))
  const native = 'node_modules/addon/native.node'
  const before = statSync(join(previous, native)).ino
  assert.equal(await run(), true)
  const pkg = join(paths.dsh, 'node_modules', cli)
  assert.equal(readFileSync(join(pkg, 'lib/bin.js'), 'utf8'), 'new')
  assert.equal(statSync(join(pkg, 'lib/bin.js')).mode & 0o777, 0o711)
  assert.equal(readFileSync(join(pkg, 'src/main.ts'), 'utf8'), 'source')
  for (const path of ['lib/old.js', 'lib/bin.js.map', 'lib/types.d.ts']) assert.ok(!existsSync(join(pkg, path)))
  assert.equal(JSON.parse(readFileSync(join(pkg, 'package.json'))).scripts, undefined)
  assert.equal(statSync(join(paths.dsh, native)).ino, before)
  const descriptor = await verify()
  assert.equal(descriptor.files.find(entry => entry.path === `node_modules/${cli}/lib/bin.js`).executable, true)
})

test('changed production dependencies fall back before replacing any package', async t => {
  const { previous, paths, pack, run } = await fixture(t)
  pack(host, { 'lib/index.js': 'changed' }, { dependencies: { addon: '2' } })
  assert.equal(await run(), false)
  assert.ok(!existsSync(paths.dsh))
  assert.equal(readFileSync(join(previous, 'node_modules', cli, 'lib/old.js'), 'utf8'), 'obsolete')
})

test('a removed package cannot survive by being left out of the next descriptor', async t => {
  const { previous, paths, run } = await fixture(t)
  const removed = '@deepseek-ai/dsh-removed'
  put(join(previous, 'node_modules', removed, 'package.json'), { name: removed, version: '1.0.0' })
  assert.equal(await run([cli, host, removed]), false)
  assert.ok(!existsSync(paths.dsh))
})

test('vendor and native archives are reused from their own verified layers', async t => {
  const { previous, paths, pack, run } = await fixture(t)
  for (const [id, dir] of [['cordis', paths.packedVendor], ['node-addon-system', paths.packedLandlock]]) {
    pack(`@deepseek-ai/${id}`, { 'index.js': id })
    pack(`@deepseek-ai/${id}`, { 'index.js': id })
    mkdirSync(dir, { recursive: true })
    const file = `deepseek-ai-${id}-1.0.0.tgz`
    renameSync(join(dirname(previous), 'archives', file), join(dir, file))
  }
  assert.equal(await run(), true)
})

test('packages containing generated native files require full prepare', async t => {
  const { previous, paths, run } = await fixture(t)
  put(join(previous, 'node_modules', cli, 'native/bin/animator'), 'built')
  assert.equal(await run(), false)
  assert.ok(!existsSync(paths.dsh))
})

test('a nested installed copy cannot keep serving an old implementation', async t => {
  const { previous, paths, run } = await fixture(t)
  put(join(previous, 'node_modules', host, 'node_modules', cli, 'lib/old.js'), 'nested')
  assert.equal(await run(), false)
  assert.ok(!existsSync(paths.dsh))
})

test('a redirected package scope stops before any external files can be replaced', async t => {
  const { previous, paths, run } = await fixture(t)
  const scope = join(previous, 'node_modules/@deepseek-ai')
  const external = join(paths.root, 'outside')
  await assert.rejects(run(undefined, () => {
    renameSync(scope, external)
    symlinkSync(external, scope)
  }), /desktop runtime/)
  assert.ok(existsSync(join(external, 'dsh/lib/old.js')))
  assert.ok(!existsSync(paths.dsh))
})
