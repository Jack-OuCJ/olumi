// One local transaction. No quit IPC, process termination or resume path.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { join, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

function run(file, args) {
  return execFileSync(file, args, { encoding: 'utf8', env: {}, stdio: 'pipe', timeout: 120_000 }).trim()
}

// APFS clonefile emits source-side metadata events, indistinguishable from
// concurrent changes. Use regular copies for the monitored data directories.
const copy = (src, dest) => run('/bin/cp', ['-Rp', src, dest])
const save = (path, value) => fs.writeFileSync(path, JSON.stringify(value, null, 2) + '\n', {
  flag: 'wx', mode: 0o600, flush: true,
})

// Hash link text, never the external plugin directory it may point to.
function digest(root) {
  const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(1024 * 1024)
  function visit(name) {
    const path = join(root, name), stat = fs.lstatSync(path)
    hash.update(JSON.stringify([name, stat.mode, stat.isFile() ? stat.size : null]))
    if (stat.isDirectory()) {
      for (const child of fs.readdirSync(path).sort()) visit(join(name, child))
    } else if (stat.isSymbolicLink()) hash.update(JSON.stringify(fs.readlinkSync(path)))
    else if (stat.isFile()) {
      const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
      try {
        for (let n; (n = fs.readSync(fd, buffer));) hash.update(buffer.subarray(0, n))
      } finally { fs.closeSync(fd) }
    } else throw Error('数据目录含未关闭的特殊文件')
  }
  visit('')
  return hash.digest('hex')
}

// Include databases created during shutdown. Nested state archives and Chromium
// caches are copied as data, not opened as active SQLite stores.
export function inventory(roots, known) {
  const files = new Set(known)
  for (const [key, root] of Object.entries(roots)) {
    if (!['state', 'search', 'electron', 'storages'].includes(key) && !key.startsWith('extra-')) continue
    for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue
      const file = entry.name, path = join(entry.parentPath, file)
      if (key === 'electron' ? file !== 'declarative_performance_observer.db' : !/\.(sqlite3?|db3?)$/i.test(file)) continue
      if (key === 'state' && (relative(root, path).split(sep).length > 2 ||
        (file === 'state.db' && fs.lstatSync(path).size === 0))) continue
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
  assert.equal(sql(dest, 'PRAGMA journal_mode=DELETE; PRAGMA integrity_check;'), 'delete\nok')
  assert.ok(Number(sql(dest, 'SELECT count(*) FROM sqlite_schema')) > 0)
  return { source, file, digest: digest(dest) }
}

export async function upgrade(io) {
  const { app, source, record, roots, verify, stopped } = io
  assert.ok(io.builds?.old && io.builds.new)
  fs.mkdirSync(record, { mode: 0o700 }) // Exclusive: never resume a previous attempt.
  assert.equal(fs.realpathSync(record), record)
  const staged = join(record, 'exchange.app')
  verify(app, 'old'); verify(source, 'new')
  copy(source, staged); verify(staged, 'new')
  await io.wait()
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
  try {
    await arm(Object.values(roots))
    await publish(io, staged, arm, fence)
  } finally { for (const watcher of watches) watcher.close() }
  const ready = await io.launch()
  save(join(record, 'success.json'), ready)
  console.log('已重开一次，版本和本机服务核验通过。')
}

async function publish(io, staged, arm, fence) {
  const { app, source, record, roots, verify } = io
  console.log('已退出，正在核对停机备份…')
  const databases = inventory(roots, io.databases)
  const hashes = {}
  for (const [name, path] of Object.entries(roots)) {
    assert.equal(fs.realpathSync(path), path)
    hashes[name] = digest(path)
    copy(path, join(record, name))
    assert.equal(digest(join(record, name)), hashes[name], `备份不一致：${name}`)
  }
  fs.mkdirSync(join(record, 'scratch'), { mode: 0o700 })
  assert.ok(databases.length)
  const copies = databases.map((path, i) => snapshot(record, roots, path, i))
  const previous = join(record, 'previous.app')
  copy(app, previous); verify(previous, 'old')
  const manifest = { app, source, roots, hashes, databases: copies, builds: io.builds }
  save(join(record, 'snapshot.json'), manifest)
  const archived = [...Object.keys(roots), 'snapshot.json', 'previous.app', ...copies.map(c => c.file)]
  await arm(archived.map(name => join(record, name)))
  assert.deepEqual(JSON.parse(fs.readFileSync(join(record, 'snapshot.json'))), manifest)
  verify(previous, 'old')
  for (const { file, digest: expected } of copies) assert.equal(digest(join(record, file)), expected)
  for (const [name, path] of Object.entries(roots)) {
    assert.equal(digest(join(record, name)), hashes[name], `备份不一致：${name}`)
    assert.equal(digest(path), hashes[name], `数据发生变化：${name}`)
  }
  function identity(path) {
    const stat = fs.lstatSync(path, { bigint: true })
    assert.ok(stat.isDirectory())
    return [stat.dev, stat.ino]
  }
  const original = identity(app), candidate = identity(staged)
  verify(staged, 'new'); verify(app, 'old')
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
}
