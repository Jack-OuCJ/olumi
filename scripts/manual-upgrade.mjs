// One local transaction. No quit IPC, process termination or resume path.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { join, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { copyRoot } from './backup-copy.mjs'
import { digest } from './backup-digest.mjs'
import { occupied, QuitTimeout } from './manual-macos.mjs'

function run(file, args) {
  return execFileSync(file, args, { encoding: 'utf8', env: {}, stdio: 'pipe', timeout: 120_000 }).trim()
}

// App bundles are independent of the incremental cold data roots.
const copy = (src, dest) => run('/bin/cp', ['-Rp', src, dest])
const save = (path, value) => fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n', {
  flag: 'wx', mode: 0o600, flush: true,
})

// Node's recursive readdir can descend into directory links on macOS.
function* regularFiles(root) {
  for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
    if (entry.isDirectory()) yield* regularFiles(join(root, entry.name))
    else if (entry.isFile()) yield entry
  }
}

// Include databases created during shutdown. Nested state archives and Chromium
// caches are copied as data, not opened as active SQLite stores.
export function inventory(roots, known) {
  const files = new Set(known)
  for (const [key, root] of Object.entries(roots)) {
    if (!['state', 'search', 'electron', 'storages'].includes(key) && !key.startsWith('extra-')) continue
    for (const entry of regularFiles(root)) {
      const file = entry.name, path = join(entry.parentPath, file)
      if (key === 'electron' ? file !== 'declarative_performance_observer.db' : !/\.(sqlite3?|db3?)$/i.test(file)) continue
      if (key === 'state') {
        const parts = relative(root, path).split(sep)
        // Keep archived bytes, but don't promote old install snapshots to live
        // databases. Explicit paths and open Host databases remain in `files`.
        if (parts.length > 2 || /^(backup|install-worker-isolation)-[a-f0-9]{12}(-r\d+)?$/.test(parts[0]) ||
            (file === 'state.db' && fs.lstatSync(path).size === 0)) continue
      }
      files.add(path)
    }
  }
  return [...files].sort()
}

// Recover the WAL only on a scratch copy. Neither live nor archived DBs are opened by SQLite.
function snapshot(record, roots, source, index) {
  const [key, root] = Object.entries(roots).find(([, path]) => source.startsWith(path + sep)) ?? []
  assert.ok(root && fs.realpathSync(source) === source, '数据库不在备份范围内')
  const archived = join(record, key, relative(root, source))
  const work = join(record, 'scratch', `${index}.sqlite`), file = `verified-${index}.sqlite`
  for (const suffix of ['', '-wal', '-journal']) {
    const path = archived + suffix, stat = fs.lstatSync(path, { throwIfNoEntry: false })
    if (suffix && !stat) continue
    assert.ok(stat?.isFile() && (suffix || stat.size > 0) && fs.realpathSync(path) === path)
    fs.copyFileSync(path, work + suffix, fs.constants.COPYFILE_EXCL)
  }
  const sql = (path, text) => run('/usr/bin/sqlite3', ['-batch', '-bail', '-init', '/dev/null', path, text])
  assert.equal(sql(work, 'PRAGMA integrity_check;'), 'ok')
  const dest = join(record, file)
  assert.ok(!dest.includes("'"))
  sql(work, `.backup '${dest}'`)
  assert.equal(sql(dest, 'PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA integrity_check;'), 'exclusive\ndelete\nok')
  assert.ok(Number(sql(dest, 'SELECT count(*) FROM sqlite_schema')) > 0)
  return { source, file, digest: digest(dest) }
}

function identity(path) {
  const stat = fs.lstatSync(path, { bigint: true })
  assert.ok(stat.isDirectory() && fs.realpathSync(path) === path)
  return [stat.dev, stat.ino]
}

function workFiles(scratch, count) {
  return fs.readdirSync(scratch).sort().map(name => {
    const match = /^(\d+)\.sqlite(?:-wal|-shm|-journal)?$/.exec(name)
    const stat = fs.lstatSync(join(scratch, name), { bigint: true })
    assert.ok(stat.isFile() && stat.nlink === 1n && match && Number(match[1]) < count)
    return [name, stat.dev, stat.ino, stat.size, stat.ctimeNs]
  })
}

function verifyArchive(record, manifest, verify) {
  const file = join(record, 'snapshot.json')
  assert.ok(fs.lstatSync(file).isFile())
  assert.deepEqual(JSON.parse(fs.readFileSync(file)), manifest)
  verify(join(record, 'previous.app'), 'old')
  for (const { file, digest: expected } of manifest.databases) assert.equal(digest(join(record, file)), expected)
  for (const [name, hash] of Object.entries(manifest.hashes)) {
    assert.equal(digest(join(record, name)), hash, `备份不一致：${name}`)
  }
}

export async function upgrade(io) {
  const { app, source, record, roots, verify, stopped } = io
  assert.ok(io.builds?.old && io.builds.new)
  fs.mkdirSync(record, { mode: 0o700 }) // Exclusive: never resume a previous attempt.
  const owner = identity(record)
  const staged = join(record, 'exchange.app')
  verify(app, 'old'); verify(source, 'new')
  copy(source, staged); verify(staged, 'new')
  const before = identity(app), pending = identity(staged)
  try { await io.wait() } catch (error) {
    if (error instanceof QuitTimeout) {
      try {
        await io.confirmRunning()
        verify(app, 'old'); verify(staged, 'new')
        assert.equal(occupied([staged]).length, 0)
        assert.deepEqual(identity(record), owner)
        assert.deepEqual(identity(app), before)
        assert.deepEqual(identity(staged), pending)
        fs.rmSync(staged, { recursive: true })
        console.log('未发生交换，已回收本轮暂存应用。')
      } catch { console.warn('暂存应用未确认回收，请保留现场。') }
    }
    throw error
  }
  stopped()
  // lsof cannot see a writer that already closed its file. Keep recursive
  // macOS change notifications active throughout the cold copy and swap.
  const watches = []
  let changed = false
  async function arm(paths) {
    let armed = false
    for (const path of paths) {
      const watcher = fs.watch(path, { recursive: fs.statSync(path).isDirectory() }, () => { if (armed) changed = true })
      watches.push(watcher.on('error', () => { changed = true }))
    }
    // FSEvents can deliver queued quit/copy events after subscription. Take
    // the full content baseline only after this group has started watching.
    await delay(500)
    armed = true
  }
  async function fence() {
    stopped()
    // Check for open writers on both sides of a quiet interval. The second
    // synchronous inspection can itself overlap a write-and-close, so allow
    // another delivery interval before committing to either irreversible step.
    await delay(500)
    stopped()
    await delay(500)
    assert.ok(!changed, '停机数据或备份发生变化，或文件监测已失效')
  }
  let published
  try {
    await arm(Object.values(roots))
    published = await publish(io, staged, arm, fence)
  } finally { for (const watcher of watches) watcher.close() }
  const ready = await io.launch()
  assert.deepEqual(identity(record), owner)
  const { manifest, original, candidate, scratch, work } = published
  assert.deepEqual(identity(app), candidate)
  verify(app, 'new')
  verifyArchive(record, manifest, verify)
  verify(staged, 'old')
  save(join(record, 'success.json'), ready)
  console.log('已重开一次，版本和本机服务核验通过。')
  // Only now are the swapped-out original and WAL work area redundant.
  // Never resume interrupted housekeeping or enroll it in automatic rotation.
  try {
    assert.equal(occupied([scratch, staged]).length, 0)
    assert.deepEqual(identity(record), owner)
    assert.deepEqual(identity(staged), original)
    assert.deepEqual(identity(scratch), work)
    assert.deepEqual(workFiles(scratch, manifest.databases.length), published.files)
    fs.rmSync(scratch, { recursive: true })
    fs.rmSync(staged, { recursive: true })
    return true
  } catch {
    console.warn('未完成备份收尾，保留现场，不参与轮换。')
    return false
  }
}

async function publish(io, staged, arm, fence) {
  const { app, source, record, roots, verify } = io
  console.log('已退出，正在核对停机备份…')
  const databases = inventory(roots, io.databases)
  const hashes = {}
  let reusedBytes = 0
  for (const [name, path] of Object.entries(roots)) {
    assert.equal(fs.realpathSync(path), path)
    hashes[name] = digest(path)
    const basis = io.basis && join(io.basis, name)
    reusedBytes += copyRoot(path, join(record, name), basis, databases).reusedBytes
    assert.equal(digest(join(record, name)), hashes[name], `备份不一致：${name}`)
  }
  const scratch = join(record, 'scratch')
  fs.mkdirSync(scratch, { mode: 0o700 })
  const work = identity(scratch)
  assert.ok(databases.length)
  const copies = databases.map((path, i) => snapshot(record, roots, path, i))
  const files = workFiles(scratch, copies.length)
  const previous = join(record, 'previous.app')
  copy(app, previous); verify(previous, 'old')
  const manifest = {
    app, source, roots, hashes, databases: copies, builds: io.builds,
    previousDigest: digest(previous), installedDigest: digest(staged), reusedBytes,
  }
  save(join(record, 'snapshot.json'), manifest)
  const archived = [...Object.keys(roots), 'snapshot.json', 'previous.app', ...copies.map(c => c.file)]
  await arm(archived.map(name => join(record, name)))
  verifyArchive(record, manifest, verify)
  for (const [name, path] of Object.entries(roots)) {
    assert.equal(digest(path), hashes[name], `数据发生变化：${name}`)
  }
  const original = identity(app), candidate = identity(staged)
  verify(source, 'new'); verify(staged, 'new'); verify(app, 'old')
  // Keychain and Git can block. Drain write notifications and confirm the
  // app is still stopped after that lookup. Never gate rollback on a release.
  io.recheck()
  await fence()
  assert.deepEqual(identity(app), original)
  assert.deepEqual(identity(staged), candidate)
  io.exchange(staged, app)
  console.log('已交换主程序，正在核验新旧版本…')
  verify(staged, 'old')
  try { verify(app, 'new') } catch (cause) {
    // Roll back only these two directories, before launch, while still idle.
    await fence()
    assert.deepEqual(identity(app), candidate)
    assert.deepEqual(identity(staged), original)
    io.exchange(staged, app)
    verify(app, 'old')
    throw Error('新版核验失败，已恢复并核验旧版，未重开', { cause })
  }
  await fence()
  assert.deepEqual(identity(app), candidate)
  assert.deepEqual(identity(staged), original)
  return { manifest, original, candidate, scratch, work, files }
}
