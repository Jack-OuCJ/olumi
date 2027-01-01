import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { inventory, upgrade } from '../scripts/manual-upgrade.mjs'
import { observeExits, occupied, waitForOwner, writers } from '../scripts/manual-macos.mjs'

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
    recheck() {},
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
  assert.equal(build(join(io.record, 'previous.app')), 'old')
  assert.equal(fs.existsSync(join(io.record, 'exchange.app')), false)
  assert.equal(fs.existsSync(join(io.record, 'scratch')), false)
  const manifest = JSON.parse(fs.readFileSync(join(io.record, 'snapshot.json')))
  assert.deepEqual(manifest.builds, io.builds)
  assert.equal(sql(join(io.record, manifest.databases[0].file), 'select sum(v) from items'), '3')
  assert.equal(fs.readlinkSync(join(io.record, 'data/link')), '../external')
  assert.equal(JSON.parse(fs.readFileSync(join(io.record, 'success.json'))).pid, 42)
})

test('a replaced scratch file during launch prevents removal and rotation', { skip: !mac }, async t => {
  const { io, build } = fixture(t)
  const path = join(io.record, 'scratch/0.sqlite')
  const launch = io.launch
  io.launch = () => {
    fs.writeFileSync(path, 'unexpected')
    return launch()
  }
  assert.equal(await upgrade(io), false)
  assert.equal(fs.readFileSync(path, 'utf8'), 'unexpected')
  assert.equal(build(join(io.record, 'exchange.app')), 'old')
  assert.ok(fs.existsSync(join(io.record, 'success.json')))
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

for (const state of ['idle', 'reader', 'uncertain', 'replaced', 'busy', 'closing']) {
  test(`timeout before swap: ${state}`, { skip: !mac }, async t => {
    const { io, build, launches } = fixture(t)
    const staged = join(io.record, 'exchange.app')
    let reader
    io.confirmRunning = async () => { if (state === 'uncertain') throw Error('lost host') }
    io.wait = async () => {
      if (state === 'reader') reader = fs.openSync(join(staged, 'build'), 'r')
      if (state === 'replaced') {
        fs.renameSync(staged, join(io.record, 'moved.app'))
        fs.cpSync(io.source, staged, { recursive: true })
      }
      // A quit dialog or disconnect can straddle the deadline. Even if the
      // original Host is ready again afterwards, this was not an idle timeout.
      const last = ['busy', 'closing'].includes(state) ? state : 'ready'
      await waitForOwner({ poll: () => false, status: async () => last }, 10)
    }
    try { await assert.rejects(upgrade(io), /时限/) }
    finally { if (reader !== undefined) fs.closeSync(reader) }
    assert.equal(build(io.app), 'old')
    assert.equal(launches(), 0)
    assert.equal(fs.existsSync(staged), state !== 'idle')
    assert.equal(fs.existsSync(join(io.record, 'success.json')), false)
  })
}

test('database discovery never follows directory links or promotes a file link', { skip: !mac }, t => {
  const { io, db } = fixture(t)
  const storages = join(io.roots.data, '..', 'storage')
  fs.mkdirSync(storages)
  fs.symlinkSync('../data', join(storages, 'link'))
  assert.deepEqual(inventory({ storages }, []), [])
  fs.symlinkSync(db, join(storages, 'external.sqlite'))
  assert.deepEqual(inventory({ storages }, []), [])
})

test('state archives stay in the cold tree without extra SQLite exports; explicit databases win', { skip: !mac }, t => {
  const { io } = fixture(t)
  const state = io.roots.data
  const paths = ['backup-123456789abc', 'install-worker-isolation-123456789abc-r2', 'backup-service', 'superagent-desktop']
    .map(name => {
      fs.mkdirSync(join(state, name))
      const file = join(state, name, 'orchestrator.sqlite')
      fs.writeFileSync(file, 'fixture')
      return file
    })
  assert.deepEqual(inventory({ state }, [paths[0]]), [paths[0], paths[2], paths[3], join(state, 'state.sqlite')].sort())
  assert.deepEqual(inventory({ state }, []), [paths[2], paths[3], join(state, 'state.sqlite')].sort())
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

for (const change of ['reopen', 'write']) {
  test(`refuse ${change} during final release lookup before swap`, { skip: !mac }, async t => {
    const { io, build, launches } = fixture(t)
    let reopened = false, swaps = 0
    io.recheck = () => {
      if (change === 'reopen') reopened = true
      else fs.writeFileSync(join(io.roots.data, 'late-write'), 'changed')
    }
    io.stopped = () => assert.ok(!reopened, 'reopened')
    io.exchange = () => { swaps++; throw Error('unexpected swap') }
    await assert.rejects(upgrade(io), /reopened|发生变化/)
    assert.equal(swaps, 0)
    assert.equal(launches(), 0)
    assert.equal(build(io.app), 'old')
  })
}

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
    assert.ok(occupied([db]).includes(process.pid))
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
  assert.equal(build(join(io.record, 'previous.app')), 'old')
  assert.equal(fs.existsSync(join(io.record, 'exchange.app')), false)
})

for (const outcome of ['ready', 'wrong version', 'wrong service', 'owner refused', 'changed during quit', 'changed during backup']) {
  test(`manual deployment: pin both processes, preserve data and check the reopened Host: ${outcome}`,
    { skip: !mac }, t => exerciseDeployment(t, outcome))
}

async function exerciseDeployment(t, outcome) {
  const { io, build, db } = fixture(t)
  const home = join(io.app, '..'), app = join(home, 'Applications/olumi.app')
  fs.mkdirSync(join(home, 'Applications'))
  fs.renameSync(io.app, app)
  fs.mkdirSync(join(home, '.dsh/profiles/desktop'), { recursive: true })
  const builds = ['old', 'new', 'third', 'fourth', 'fifth'].map((name, i) => [name, {
    version: `${i + 1}.0.0`, commit: String(i).repeat(40), digest: String(i).repeat(64),
  }])
  const versions = new Map(builds)
  let old = versions.get('old'), target = versions.get('new')
  const product = 'c'.repeat(40)
  let pid = 10, launches = 0, closed = false, confirmations = 0
  const hosts = []
  const request = { source: io.source, target, product, directories: [io.roots.data], databases: [db],
    inspectBundle: path => versions.get(build(path)), recheck() {}, check: true }
  const platform = {
    home, installedMacOSApp: () => app, runningPid: () => pid,
    async confirmInstall() { confirmations++; return outcome !== 'owner refused' },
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
      assert.equal(pid, undefined); assert.equal(previous, 10); assert.equal(build(path), build(io.source))
      launches++; return pid = 20
    },
  }
  const { deployLocal } = await import('../scripts/manual-local.mjs')
  await deployLocal(request, platform)
  assert.equal(confirmations, 0)
  assert.equal(launches, 0)
  assert.equal(fs.existsSync(join(home, '.dsh/backups')), false)
  request.check = false
  if (outcome === 'owner refused') {
    await assert.rejects(deployLocal(request, platform), /取消/)
    assert.equal(confirmations, 1)
    assert.equal(pid, 10)
    assert.equal(launches, 0)
    assert.equal(fs.existsSync(join(home, '.dsh/backups')), false)
    return
  }
  if (outcome.startsWith('changed during')) {
    let archived = false, exchanges = 0
    platform.verifySignature = path => { if (basename(path) === 'previous.app') archived = true }
    platform.exchange = () => { exchanges++; throw Error('unexpected exchange') }
    request.recheck = () => {
      if (outcome === 'changed during quit' ? pid === undefined : archived) throw Error('release changed')
    }
    await assert.rejects(deployLocal(request, platform), /release changed/)
    assert.equal(exchanges, 0)
    assert.equal(launches, 0)
    assert.equal(build(app), 'old')
    return
  }
  if (outcome !== 'ready') {
    await assert.rejects(deployLocal(request, platform), /版本不符|unexpected service/)
    assert.equal(launches, 1)
    const parent = join(home, '.dsh/backups')
    const [run] = fs.readdirSync(parent)
    assert.equal(build(join(parent, run, 'previous.app')), 'old')
    assert.equal(build(join(parent, run, 'exchange.app')), 'old')
    assert.ok(fs.existsSync(join(parent, run, 'scratch')))
    assert.equal(fs.existsSync(join(parent, run, 'success.json')), false)
    return
  }
  const attachment = join(home, '.dsh/attachments')
  fs.mkdirSync(attachment)
  fs.writeFileSync(join(attachment, 'asset'), Buffer.alloc(1024 * 1024, 7))
  const record = await deployLocal(request, platform)
  assert.equal(closed, true)
  assert.equal(launches, 1)
  assert.equal(hosts.at(-1), 21)
  const ready = JSON.parse(fs.readFileSync(join(record, 'success.json')))
  assert.deepEqual(ready, { ...await platform.status(20), app, product, digest: target.digest })
  assert.equal(sql(join(record, 'verified-0.sqlite'), 'select sum(v) from items'), '4')
  const cli = (...args) => JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/backups.mjs'), ...args], {
    env: { HOME: home }, encoding: 'utf8', stdio: 'pipe',
  }))
  assert.ok(fs.existsSync(join(record, 'seal.json')))
  const retained = []
  for (const [name, next] of builds.slice(2)) {
    pid = 10
    old = target
    request.target = target = next
    fs.writeFileSync(join(io.source, 'build'), name)
    fs.writeFileSync(join(attachment, 'note'), name)
    retained.push(await deployLocal(request, platform))
  }
  fs.writeFileSync(join(attachment, 'asset'), 'changed')
  assert.equal(fs.existsSync(record), false)
  assert.equal(cli('list').records.length, 3)
  for (const [i, path] of retained.entries()) {
    const info = cli('check', basename(path))
    assert.equal(info.previous.version, builds[i + 1][1].version)
    assert.ok(info.reusedBytes >= 1024 * 1024)
    assert.equal(fs.readFileSync(join(path, 'attachments/note'), 'utf8'), builds[i + 2][0])
    assert.equal(fs.statSync(join(path, 'attachments/asset')).size, 1024 * 1024)
    assert.equal(sql(join(path, 'verified-0.sqlite'), 'select sum(v) from items'), String(7 + i * 3))
  }
  const keep = basename(retained[0])
  assert.deepEqual(cli('keep', keep), { kept: keep })
  const plan = cli('preview')
  assert.match(plan.records.find(item => item.name === keep).reasons.join(), /KEEP/)
  assert.deepEqual(cli('apply', plan.token), { removed: [] })
}
