import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { digest } from '../scripts/backup-digest.mjs'
import * as backups from '../scripts/backup-rotation.mjs'

const mac = process.platform === 'darwin'

function fixture(t) {
  const home = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'olumi-rotation-'))
  t.after(() => {
    assert.equal(fs.realpathSync(home), home)
    assert.ok(home.startsWith(join(fs.realpathSync(tmpdir()), 'olumi-rotation-')))
    fs.rmSync(home, { recursive: true })
  })
  const parent = join(home, '.dsh/backups'), app = join(home, 'Applications/olumi.app')
  const profile = join(home, '.dsh/profiles/desktop'), db = join(profile, 'state.db')
  for (const path of [parent, app, profile]) fs.mkdirSync(path, { recursive: true, mode: 0o700 })
  const sqlite = new DatabaseSync(db)
  try { sqlite.exec('CREATE TABLE data(v); INSERT INTO data VALUES (42)') } finally { sqlite.close() }
  fs.writeFileSync(join(app, 'build'), '0')
  fs.symlinkSync('build', join(app, 'link'))
  const build = n => ({ version: `1.0.${n}`, digest: String(n).padStart(64, 'a'), commit: String(n).padStart(40, 'b') })
  let n = 0
  function deploy(prepare) {
    const record = join(parent, `olumi-v2-${randomUUID()}`)
    fs.mkdirSync(record, { mode: 0o700 })
    const copy = (src, name) => fs.cpSync(src, join(record, name), { recursive: true, verbatimSymlinks: true })
    copy(app, 'previous.app'); copy(profile, 'profile'); copy(db, 'verified-0.sqlite')
    const builds = { old: build(n), new: build(++n) }
    fs.writeFileSync(join(app, 'build'), String(n))
    const snapshot = { app, source: join(home, 'staged.app'), roots: { profile }, hashes: { profile: digest(profile) },
      databases: [{ source: db, file: 'verified-0.sqlite', digest: digest(db) }], builds,
      installedDigest: digest(app), previousDigest: digest(join(record, 'previous.app')), reusedBytes: 0 }
    const success = { ...builds.new, type: 'ready', pid: 12, hostPid: 13, port: 4321, app, product: 'c'.repeat(40) }
    prepare?.(record, snapshot, success)
    fs.writeFileSync(join(record, 'snapshot.json'), JSON.stringify(snapshot))
    fs.writeFileSync(join(record, 'success.json'), JSON.stringify(success))
    backups.seal(record)
    return record
  }
  return { home, parent, app, deploy }
}

test('check authenticates a complete recovery point, independently of live files and link targets', t => {
  const { home, app, deploy } = fixture(t)
  const external = join(home, 'plugin')
  fs.symlinkSync(external, join(home, '.dsh/profiles/desktop/plugin'))
  const record = deploy()
  fs.writeFileSync(external, 'not archived'); fs.writeFileSync(join(app, 'build'), 'changed')
  const before = digest(record), info = backups.check(record)
  assert.equal(info?.name, basename(record))
  assert.equal(info.version, '1.0.1')
  assert.equal(info.previous.version, '1.0.0')
  assert.ok(info.bytes > 2 * 8192)
  assert.equal(digest(record), before)
  assert.throws(() => backups.seal(record))
  fs.writeFileSync(join(record, 'previous.app/build'), 'X')
  assert.throws(() => backups.check(record))
})

test('only a finalized, internally consistent deployment can be registered', t => {
  const { parent, deploy } = fixture(t)
  const bad = [
    record => fs.writeFileSync(join(record, 'previous.app/build'), 'modified after verification'),
    record => fs.mkdirSync(join(record, 'scratch')),
    record => fs.writeFileSync(join(record, 'profile/state.db'), 'lost'),
    record => fs.writeFileSync(join(record, 'verified-0.sqlite'), 'corrupt'),
    (_, snapshot) => { snapshot.databases[0].file = '../external' },
    (_, snapshot) => { snapshot.roots['../outside'] = '/other' },
    (_, snapshot, success) => { success.digest = '0'.repeat(64) },
    (_, snapshot, success) => { delete success.product },
    (_, snapshot, success) => { success.type = 'error' },
    (_, snapshot, success) => { delete success.hostPid },
    (_, snapshot, success) => { success.port = 0 },
    (_, snapshot) => { snapshot.builds.new.name = '../outside' },
    (_, snapshot) => { snapshot.files = ['../outside'] },
    (_, snapshot) => { delete snapshot.installedDigest },
    record => fs.linkSync(join(record, 'previous.app/build'), join(record, 'previous.app/alias')),
    record => fs.symlinkSync('../elsewhere', join(record, 'verified-0.sqlite-shm')),
  ]
  for (const change of bad) assert.throws(() => deploy(change), String(change))
  for (const name of fs.readdirSync(parent)) assert.ok(!fs.existsSync(join(parent, name, 'seal.json')))
  const path = deploy(record => fs.writeFileSync(join(record, 'verified-0.sqlite-shm'), 'shared memory'))
  assert.equal(backups.check(path).name, basename(path))
  fs.writeFileSync(join(path, 'verified-0.sqlite-shm'), 'changed')
  assert.throws(() => backups.check(path))
})

test('latest ignores newer damaged, copied, legacy and redirected records (not directory mtime)', t => {
  const { parent, deploy } = fixture(t)
  assert.equal(backups.latest(parent), undefined)
  const first = deploy(), good = deploy(), damaged = deploy()
  fs.writeFileSync(join(damaged, 'success.json'), '{}')
  const copy = join(parent, `olumi-v2-${randomUUID()}`), alias = join(parent, `olumi-v2-${randomUUID()}`)
  fs.cpSync(good, copy, { recursive: true, verbatimSymlinks: true })
  fs.symlinkSync(good, alias)
  fs.mkdirSync(join(parent, `olumi-${randomUUID()}`))
  fs.writeFileSync(join(first, 'KEEP'), '')
  for (const path of [copy, alias, damaged]) assert.throws(() => backups.check(path))
  assert.equal(backups.latest(parent), good)
  fs.writeFileSync(join(good, 'verified-0.sqlite'), 'broken')
  assert.equal(backups.latest(parent), first)
})

test('read-only preview retains three recent successes, current rollback, KEEP, and all unmanaged records', { skip: !mac }, t => {
  const { parent, app, deploy } = fixture(t)
  const [current, pinned, obsolete, ...recent] = Array.from({ length: 6 }, () => deploy())
  fs.writeFileSync(join(app, 'build'), '1')
  fs.writeFileSync(join(pinned, 'KEEP'), '')
  const invalid = [join(parent, `olumi-v2-${randomUUID()}`), join(parent, 'olumi-old'), join(parent, 'plugin')]
  for (const path of invalid) fs.mkdirSync(path)
  fs.writeFileSync(join(parent, 'other'), 'unknown')
  const before = digest(parent), plan = backups.preview(parent, app)
  assert.deepEqual(plan?.candidates, [basename(obsolete)])
  assert.equal(digest(parent), before)
  assert.equal(plan.records.length, 10)
  const item = path => plan.records.find(entry => entry.name === basename(path))
  assert.match(item(pinned).reasons.join(), /KEEP/)
  assert.match(item(current).reasons.join(), /当前/)
  for (const path of recent) assert.match(item(path).reasons.join(), /最近/)
  for (const path of invalid) assert.ok(item(path).reasons.length)
  assert.equal(item('other').bytes, 7)
  assert.equal(plan.candidateBytes, backups.check(obsolete).bytes)
  assert.equal(plan.totalBytes, plan.records.reduce((sum, item) => sum + item.bytes, 0))
  assert.match(plan.token, /^[a-f0-9]{64}$/)
  fs.writeFileSync(join(app, 'build'), 'unknown')
  assert.deepEqual(backups.preview(parent, app).candidates, [])
})

test('references in sibling links and deployment manifests, even in an unsealed archive, pin their targets', { skip: !mac }, t => {
  const { home, parent, app, deploy } = fixture(t)
  const [absolute, relative, manifest, eligible] = Array.from({ length: 7 }, () => deploy())
  const plugin = join(parent, 'plugin')
  fs.mkdirSync(plugin)
  fs.symlinkSync(join(absolute, 'profile'), join(parent, 'alias'))
  fs.symlinkSync(`../${basename(relative).toUpperCase()}`, join(plugin, 'link'))
  fs.writeFileSync(join(plugin, 'manifest.json'), JSON.stringify({ basis: manifest }))
  fs.symlinkSync(join(home, 'absent'), join(plugin, 'snapshot.json'))
  const plan = backups.preview(parent, app)
  assert.deepEqual(plan.candidates, [basename(eligible)])
  for (const path of [absolute, relative, manifest]) {
    assert.match(plan.records.find(item => item.name === basename(path)).reasons.join(), /引用/)
  }
})

test('legacy backup/manifest.json protects referenced records and malformed references stop rotation', { skip: !mac }, t => {
  const { parent, app, deploy } = fixture(t)
  const [old, idle] = Array.from({ length: 5 }, () => deploy())
  const backup = join(parent, 'legacy/backup'), manifest = join(backup, 'manifest.json')
  fs.mkdirSync(backup, { recursive: true })
  fs.writeFileSync(manifest, '{')
  assert.deepEqual(backups.preview(parent, app).candidates, [])
  fs.writeFileSync(manifest, JSON.stringify([{ source: join(old, 'profile/state.db') }]))
  const plan = backups.preview(parent, app)
  assert.deepEqual(plan.candidates, [basename(idle)])
  assert.deepEqual(backups.rotate(parent, app, plan.token), [basename(idle)])
  backups.check(old)
})

test('without an installed app list and check still work, but no cleanup can be authorized', { skip: !mac }, t => {
  const { home, parent, app, deploy } = fixture(t)
  const [old] = Array.from({ length: 4 }, () => deploy())
  const before = backups.preview(parent, app)
  fs.renameSync(app, join(home, 'saved'))
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/backups.mjs'), ...args], {
    env: { HOME: home }, encoding: 'utf8', stdio: 'pipe',
  }))
  const list = cli('list'), info = cli('check', basename(old))
  assert.equal(list.records.length, 4)
  assert.equal(list.totalBytes, before.totalBytes)
  assert.equal(list.records.find(item => item.name === info.name).version, '1.0.1')
  assert.deepEqual(cli('preview').candidates, [])
  assert.throws(() => cli('apply', before.token))
  assert.equal(cli('check', basename(old)).previous.version, '1.0.0')
})

test('even a reader protects a rotation candidate', { skip: !mac }, t => {
  const { parent, app, deploy } = fixture(t)
  const [busy, idle] = Array.from({ length: 5 }, () => deploy())
  const fd = fs.openSync(join(busy, 'verified-0.sqlite'), 'r')
  try {
    const result = backups.preview(parent, app)
    assert.deepEqual(result.candidates, [basename(idle)])
    assert.match(result.records.find(record => record.name === basename(busy)).reasons.join(), /占用/)
  } finally { fs.closeSync(fd) }
})

test('rotate under the deployment lock removes exactly the previewed records, not archived link targets', { skip: !mac }, t => {
  const { home, parent, app, deploy } = fixture(t)
  const plugin = join(home, 'plugin')
  fs.writeFileSync(plugin, 'external')
  fs.symlinkSync(plugin, join(home, '.dsh/profiles/desktop/link'))
  const [one, two, ...retained] = Array.from({ length: 5 }, () => deploy())
  const plan = backups.preview(parent, app)
  assert.deepEqual(new Set(plan.candidates), new Set([basename(one), basename(two)]))
  fs.writeFileSync(join(parent, 'olumi-deploy.lock'), `${process.pid}\n`)
  assert.deepEqual(backups.rotate(parent, app, plan.token), plan.candidates)
  assert.deepEqual(fs.readdirSync(parent).sort(), ['olumi-deploy.lock', ...retained.map(path => basename(path))].sort())
  assert.equal(fs.readFileSync(plugin, 'utf8'), 'external')
  assert.throws(() => backups.rotate(parent, app, plan.token), /预览/)
  for (const record of retained) backups.check(record)
})

test('no partial deletion if a peer changes, a reader appears, or a candidate becomes protected', { skip: !mac }, t => {
  const { parent, app, deploy } = fixture(t)
  const [first, other] = Array.from({ length: 5 }, () => deploy())
  const unknown = join(parent, 'plugin')
  fs.writeFileSync(unknown, 'abc')
  const stale = change => {
    const { token } = backups.preview(parent, app)
    change()
    const before = digest(parent)
    assert.throws(() => backups.rotate(parent, app, token), /预览/)
    assert.equal(digest(parent), before)
  }
  stale(() => fs.writeFileSync(unknown, 'def'))
  let fd
  try { stale(() => { fd = fs.openSync(join(first, 'profile/state.db'), 'r') }) }
  finally { if (fd !== undefined) fs.closeSync(fd) }
  stale(() => fs.writeFileSync(join(first, 'KEEP'), ''))
  stale(() => fs.writeFileSync(join(other, 'previous.app/build'), 'X'))
  assert.throws(() => backups.check(other))
  backups.check(first)
})

test('redirected metadata, candidate, parent and installed application never authorize deletion', { skip: !mac }, t => {
  const { home, parent, app, deploy } = fixture(t)
  const [record, victim] = Array.from({ length: 5 }, () => deploy())
  const { token } = backups.preview(parent, app)
  const external = join(home, 'unmanaged')
  fs.renameSync(record, external)
  fs.symlinkSync(external, record)
  const receipt = join(victim, 'success.json'), original = join(home, 'receipt')
  fs.renameSync(receipt, original)
  fs.symlinkSync(original, receipt)
  assert.throws(() => backups.rotate(parent, app, token), /预览/)
  assert.deepEqual(backups.preview(parent, app).candidates, [])
  assert.throws(() => backups.check(victim))
  assert.throws(() => backups.check(record))
  const link = join(home, 'alias'), redirected = join(home, 'alias.app')
  fs.symlinkSync(parent, link); fs.symlinkSync(app, redirected)
  assert.throws(() => backups.preview(link, app))
  assert.throws(() => backups.preview(parent, redirected))
  assert.ok(fs.existsSync(join(external, 'previous.app/build')))
  assert.ok(fs.existsSync(original))
})
