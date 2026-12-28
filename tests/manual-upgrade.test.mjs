import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { upgrade } from '../scripts/manual-upgrade.mjs'
import { observeExits, waitForOwner, writers } from '../scripts/manual-macos.mjs'

const sql = (file, query) => execFileSync('/usr/bin/sqlite3', ['-init', '/dev/null', file, query], { encoding: 'utf8' }).trim()
const mac = process.platform === 'darwin'

function fixture(t) {
  const root = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'olumi-test-'))
  t.after(() => {
    assert.equal(fs.realpathSync(root), root)
    assert.ok(root.startsWith(join(fs.realpathSync(tmpdir()), 'olumi-test-')))
    fs.rmSync(root, { recursive: true })
  })
  const app = join(root, 'olumi.app'), source = join(root, 'source.app'), data = join(root, 'data')
  const record = join(root, 'backup'), db = join(data, 'state.sqlite')
  for (const path of [app, source, data]) fs.mkdirSync(path)
  fs.writeFileSync(join(app, 'build'), 'old')
  fs.writeFileSync(join(source, 'build'), 'new')
  fs.symlinkSync('../external', join(data, 'link'))
  fs.chmodSync(data, 0o755)
  sql(db, 'create table items(v); insert into items values(1)')
  const build = path => fs.readFileSync(join(path, 'build'), 'utf8')
  let stopped = false, launches = 0
  const io = {
    app, source, record, roots: { data }, databases: [db], builds: { old: 'old', new: 'new' },
    verify(path, expected) { assert.equal(build(path), expected) },
    async wait() { sql(db, 'insert into items values(2)'); stopped = true },
    stopped() { assert.ok(stopped) },
    exchange(from, to) {
      // Local fixture only. The production adapter uses Darwin RENAME_SWAP.
      const old = join(root, 'temp')
      fs.renameSync(to, old); fs.renameSync(from, to); fs.renameSync(old, from)
    },
    async launch() { launches++; assert.equal(build(app), 'new'); return { pid: 42 } },
  }
  return { io, build, db, launches: () => launches }
}

test('manual exit: preserve last writes, previous app and candidate; reopen once', { skip: !mac }, async t => {
  const { io, build, launches } = fixture(t)
  await upgrade(io)
  assert.equal(launches(), 1)
  assert.equal(build(io.source), 'new')
  assert.equal(build(join(io.record, 'exchange.app')), 'old')
  const manifest = JSON.parse(fs.readFileSync(join(io.record, 'snapshot.json')))
  assert.deepEqual(manifest.builds, io.builds)
  assert.equal(sql(join(io.record, manifest.databases[0].file), 'select sum(v) from items'), '3')
  assert.equal(fs.readlinkSync(join(io.record, 'data/link')), '../external')
  assert.equal(JSON.parse(fs.readFileSync(join(io.record, 'success.json'))).pid, 42)
})

test('a cancelled prompt must disarm the waiter before any later exit', async () => {
  const states = ['busy', 'ready']
  await assert.rejects(waitForOwner({ poll: () => false, status: async () => states.shift() }, 1500), /取消/)
})

test('recover committed WAL records without the original shared-memory index', { skip: !mac }, async t => {
  const { io, db } = fixture(t)
  const scratch = join(io.roots.data, '..', 'writer.sqlite')
  const writer = new DatabaseSync(scratch)
  try {
    writer.exec('PRAGMA journal_mode=WAL; create table items(v); insert into items values(7)')
    for (const suffix of ['', '-wal']) fs.copyFileSync(scratch + suffix, db + suffix)
  } finally { writer.close() }
  io.wait = async () => {}
  io.stopped = () => assert.equal(fs.existsSync(db + '-shm'), false)
  await upgrade(io)
  assert.equal(sql(join(io.record, 'verified-0.sqlite'), 'select v from items'), '7')
})

test('waiter rejects timeout and unknown states', async () => {
  for (const state of ['ready', 'closing', 'unknown']) {
    await assert.rejects(waitForOwner({ poll: () => false, status: async () => state }, 20), /时限|未知/)
  }
})

test('discover a plugin database created after the initial inventory', { skip: !mac }, async t => {
  const { io } = fixture(t)
  io.roots['extra-0'] = join(io.roots.data, '..', 'plugin')
  fs.mkdirSync(io.roots['extra-0'])
  const wait = io.wait
  io.wait = async () => {
    await wait()
    sql(join(io.roots['extra-0'], 'late.sqlite3'), 'create table items(v)')
  }
  await upgrade(io)
  assert.equal(JSON.parse(fs.readFileSync(join(io.record, 'snapshot.json'))).databases.length, 2)
})

for (const target of ['live', 'archive', 'after swap', 'last before swap', 'last after swap']) {
  test(`reject closed transient writer: ${target}`, { skip: !mac }, async t => {
    const { io, build, launches } = fixture(t)
    const attachment = join(io.roots.data, 'attachment')
    fs.writeFileSync(attachment, 'initial')
    const verify = io.verify, stopped = io.stopped
    io.verify = (path, kind) => {
      verify(path, kind)
      if (target === 'archive' && path.endsWith('/previous.app')) fs.writeFileSync(join(io.record, 'data/attachment'), 'lost')
    }
    let checks = 0
    io.stopped = () => {
      stopped()
      checks++
      if ((target === 'live' && checks === 2) || (target === 'after swap' && build(io.app) === 'new')
        || (target === 'last before swap' && checks === 3) || (target === 'last after swap' && checks === 5)) {
        fs.writeFileSync(attachment, 'changed')
      }
    }
    await assert.rejects(upgrade(io), /变化|不一致/)
    assert.equal(launches(), 0)
    assert.equal(build(io.app), target.endsWith('after swap') ? 'new' : 'old')
  })
}

for (const reason of ['cancel', 'late writer', 'invalid database', 'tampered candidate', 'launch failed']) {
  test(`single attempt: ${reason}`, { skip: !mac }, async t => {
    const { io, build, db, launches } = fixture(t)
    if (reason === 'cancel') io.wait = async () => { throw Error('cancel') }
    if (reason === 'late writer') {
      let checks = 0
      io.stopped = () => { if (++checks === 2) throw Error('writer') }
    }
    if (reason === 'invalid database') io.databases = [join(io.roots.data, 'bad.sqlite')]
    if (reason === 'tampered candidate') fs.writeFileSync(join(io.source, 'build'), 'other')
    if (reason === 'launch failed') {
      const launch = io.launch
      io.launch = async () => { await launch(); throw Error('unavailable') }
    }
    await assert.rejects(upgrade(io))
    await assert.rejects(upgrade(io), { code: 'EEXIST' })
    const opened = reason === 'launch failed'
    assert.equal(launches(), opened ? 1 : 0)
    assert.equal(build(io.app), opened ? 'new' : 'old')
    if (opened) assert.equal(build(join(io.record, 'previous.app')), 'old')
    assert.equal(fs.existsSync(join(io.record, 'success.json')), false)
    assert.ok(fs.existsSync(db))
  })
}

test('restore a verified previous bundle if the installed candidate fails verification while stopped', { skip: !mac }, async t => {
  const { io, build, launches } = fixture(t)
  const exchange = io.exchange
  let swaps = 0
  io.exchange = (from, to) => {
    exchange(from, to)
    if (++swaps === 1) fs.writeFileSync(join(to, 'build'), 'corrupted')
  }
  await assert.rejects(upgrade(io), /已恢复/)
  assert.equal(build(io.app), 'old')
  assert.equal(build(join(io.record, 'previous.app')), 'old')
  assert.equal(launches(), 0)
  assert.equal(fs.existsSync(join(io.record, 'success.json')), false)
})

test('detect a real writer even if its file content stays unchanged', { skip: !mac }, t => {
  const { io, db } = fixture(t)
  const fd = fs.openSync(db, 'r+')
  try { assert.ok(writers([io.roots.data]).includes(process.pid)) } finally { fs.closeSync(fd) }
  assert.deepEqual(writers([io.roots.data]), [])
})

test('directory occupancy and read-only files are harmless, not a process exemption', { skip: !mac }, t => {
  const { io, db } = fixture(t)
  const previous = process.cwd(), read = fs.openSync(db, 'r')
  try {
    process.chdir(io.roots.data)
    assert.deepEqual(writers([io.roots.data]), [])
    const write = fs.openSync(db, 'r+')
    try { assert.ok(writers([io.roots.data]).includes(process.pid)) } finally { fs.closeSync(write) }
  } finally { fs.closeSync(read); process.chdir(previous) }
})

test('release grace is bounded and persistent writers remain blocking', { skip: !mac }, async t => {
  const { waitForRelease } = await import('../scripts/manual-macos.mjs')
  const { io, db } = fixture(t)
  const paths = [io.roots.data], fd = fs.openSync(db, 'r+')
  try {
    const busy = await waitForRelease(paths, 10)
    assert.ok(busy.some(item => item.pid === process.pid && item.file === db && item.mode === 'u'))
  } finally { fs.closeSync(fd) }
  const temp = fs.openSync(db, 'r+')
  setTimeout(() => fs.closeSync(temp), 5)
  assert.deepEqual(await waitForRelease(paths, 20), [])
})

// Also exercise the platform adapter when packaging dependencies are present.
const desktop = join(process.env.OLUMI_TEST_ENGINE ?? join(import.meta.dirname, '../.olumi/engine'), 'apps/desktop')
test('Darwin exit events and real atomic swap on isolated bundles', {
  skip: !mac || (!process.env.OLUMI_TEST_ENGINE && !fs.existsSync(join(desktop, 'node_modules/koffi'))),
}, async t => {
  const koffi = createRequire(join(desktop, 'package.json'))('koffi')
  const { loadMacOSRename } = await import(join(desktop, 'scripts/macos-local-install.ts'))
  const rename = await loadMacOSRename()
  const { io, build, launches } = fixture(t)
  io.exchange = (from, to) => rename(from, to, true)
  for (const code of [3, 0]) {
    const children = [code, 0].map(n => spawn('/bin/sh', ['-c', `read x; exit ${n}`]))
    const events = observeExits(koffi, children.map(c => c.pid))
    try {
      assert.equal(events.poll(), false)
      for (const child of children) child.stdin.end('exit\n')
      io.wait = () => waitForOwner({ poll: events.poll, status: async () => 'closing' }, 3000)
      io.stopped = () => assert.ok(events.poll())
      if (code) await assert.rejects(io.wait(), /非正常/)
      else await upgrade(io)
    } finally { events.close() }
  }
  assert.equal(launches(), 1)
  assert.equal(build(io.app), 'new')
  assert.equal(build(join(io.record, 'exchange.app')), 'old')
})

for (const outcome of ['ready', 'wrong version', 'wrong service']) {
  test(`manual deployment: pin both processes, preserve data and check the reopened Host: ${outcome}`,
    { skip: !mac }, t => exerciseDeployment(t, outcome))
}

async function exerciseDeployment(t, outcome) {
  const { io, build, db } = fixture(t)
  const home = join(io.app, '..'), app = join(home, 'Applications/olumi.app')
  fs.mkdirSync(join(home, 'Applications'))
  fs.renameSync(io.app, app)
  fs.mkdirSync(join(home, '.dsh/profiles/desktop'), { recursive: true })
  const old = { version: '1.0.0', commit: 'a'.repeat(40), digest: '1'.repeat(64) }
  const target = { version: '2.0.0', commit: 'b'.repeat(40), digest: '2'.repeat(64) }
  const product = 'c'.repeat(40)
  let pid = 10, launches = 0, closed = false
  const hosts = []
  const request = { source: io.source, target, product, directories: [io.roots.data], databases: [db],
    inspectBundle: path => build(path) === 'old' ? old : target, recheck() {}, check: true }
  const platform = {
    home, installedMacOSApp: () => app, runningPid: () => pid,
    status: async n => ({ pid: n, hostPid: n + 1, port: 1234, version: n === 10 ? old.version : target.version,
      commit: n === 10 || outcome === 'wrong version' ? old.commit : target.commit, type: 'ready' }),
    async verifyHost(_, ready) {
      hosts.push(ready.hostPid)
      if (ready.pid === 20 && outcome === 'wrong service') throw Error('unexpected service')
    },
    verifySignature() {},
    deploymentDatabases: (_, paths) => paths, exchange: io.exchange,
    withStagedMacOSBuild: (_, run) => run(io.source),
    observe(pids) {
      assert.deepEqual(pids, [10, 11])
      let polls = 0
      return { close() { closed = true }, poll() {
        if (++polls === 1) return false
        sql(db, 'insert into items values(3)'); pid = undefined; return true
      } }
    },
    async reopen(path, previous) {
      assert.equal(pid, undefined); assert.equal(previous, 10); assert.equal(build(path), 'new')
      launches++; return pid = 20
    },
  }
  const { deployLocal } = await import('../scripts/manual-local.mjs')
  await deployLocal(request, platform)
  assert.equal(launches, 0)
  assert.equal(fs.existsSync(join(home, '.dsh/backups')), false)
  request.check = false
  if (outcome !== 'ready') {
    await assert.rejects(deployLocal(request, platform), /版本不符|unexpected service/)
    assert.equal(launches, 1)
    const parent = join(home, '.dsh/backups')
    const [run] = fs.readdirSync(parent)
    assert.equal(build(join(parent, run, 'previous.app')), 'old')
    assert.equal(fs.existsSync(join(parent, run, 'success.json')), false)
    return
  }
  const record = await deployLocal(request, platform)
  assert.equal(closed, true)
  assert.equal(launches, 1)
  assert.equal(hosts.at(-1), 21)
  const ready = JSON.parse(fs.readFileSync(join(record, 'success.json')))
  assert.deepEqual(ready, { ...await platform.status(20), app, product, digest: target.digest })
  assert.equal(sql(join(record, 'verified-0.sqlite'), 'select sum(v) from items'), '4')
}
