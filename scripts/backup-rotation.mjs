import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { digest } from './backup-digest.mjs'
import { occupied } from './manual-macos.mjs'

const managed = /^olumi-v2-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const rootName = /^(profile|sessions|attachments|storages|state|search|electron|extra-\d+)$/
const commit = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value)
const sha = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')

function directory(path) {
  const stat = fs.lstatSync(path, { bigint: true })
  assert.ok(stat.isDirectory() && fs.realpathSync(path) === path && Number(stat.uid) === process.getuid() && !(stat.mode & 0o022n),
    '目录必须由本人拥有且不可重定向或由他人写入')
  return [String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]
}

function json(path) {
  assert.ok(fs.lstatSync(path).isFile())
  const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW)
  try { return JSON.parse(fs.readFileSync(fd, 'utf8')) } finally { fs.closeSync(fd) }
}

// Include unregistered siblings when looking for references. Match the UUID in
// link text (also relative or case-folded paths), never resolve the link.
function scan(root, device, references) {
  const state = createHash('sha256')
  let bytes = 0, safe = true
  function remember(text) {
    for (const name of text.match(/olumi-v2-[a-f0-9-]{36}/gi) ?? []) references.add(name.toLowerCase())
  }
  function visit(path) {
    const stat = fs.lstatSync(path, { bigint: true })
    assert.equal(String(stat.dev), device, '跨卷材料')
    if (Number(stat.uid) !== process.getuid()) safe = false
    // Moving a candidate to a private name changes its own ctime, not its children.
    state.update(JSON.stringify([path.slice(root.length), String(stat.ino), String(stat.mode), String(stat.size),
      String(stat.mtimeNs), path === root ? String(stat.birthtimeNs) : String(stat.ctimeNs)]))
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(path).sort()) visit(join(path, name))
      return
    }
    if (stat.nlink !== 1n || !(stat.isFile() || stat.isSymbolicLink())) safe = false
    bytes += Number(stat.size)
    if (!references) return
    if (stat.isSymbolicLink()) remember(fs.readlinkSync(path))
    // Legacy Desktop puts its deployment manifest one level below the record.
    // Do not parse unrelated manifest.json files in archived user data.
    else if (stat.isFile() && ['snapshot.json', 'success.json', 'manifest.json', 'backup/manifest.json']
      .includes(path.slice(root.length + 1))) {
      assert.ok(stat.nlink === 1n && Number(stat.uid) === process.getuid())
      remember(JSON.stringify(json(path)))
    }
  }
  visit(root)
  return { bytes, safe, stamp: state.digest('hex') }
}

function validate(snapshot, success, contents) {
  const { builds, app, installedDigest, reusedBytes, roots, hashes, databases } = snapshot
  const keys = (value, names) => assert.deepEqual(Object.keys(value).sort(), names.split(' ').sort(), '备份清单格式异常')
  keys(snapshot, 'app source roots hashes databases builds installedDigest previousDigest reusedBytes')
  keys(success, 'type pid hostPid port version commit app digest product')
  keys(builds, 'old new')
  assert.ok(sha(snapshot.previousDigest) && snapshot.previousDigest === contents['previous.app'], '旧应用摘要不符')
  assert.ok(isAbsolute(app) && isAbsolute(snapshot.source) && sha(installedDigest) && Number.isSafeInteger(reusedBytes) && reusedBytes >= 0)
  for (const build of [builds.old, builds.new]) {
    keys(build, 'version commit digest')
    assert.ok(typeof build.version === 'string' && build.version && commit(build.commit) && sha(build.digest))
  }
  assert.ok(success.type === 'ready' && success.pid !== success.hostPid && success.port <= 65535 &&
    [success.pid, success.hostPid, success.port].every(n => Number.isSafeInteger(n) && n > 0) &&
    commit(success.product) && success.app === app &&
    ['version', 'commit', 'digest'].every(key => success[key] === builds.new[key]), '成功回执与部署目标不符')
  const expected = new Set(['previous.app', 'snapshot.json', 'success.json'])
  assert.ok(roots.profile && Array.isArray(databases) && databases.length)
  assert.deepEqual(Object.keys(roots).sort(), Object.keys(hashes).sort())
  for (const [name, path] of Object.entries(roots)) {
    assert.ok(rootName.test(name) && isAbsolute(path) && contents[name] === hashes[name], '原数据摘要不符')
    expected.add(name)
  }
  for (const [index, { source, file, digest }] of databases.entries()) {
    keys(databases[index], 'source file digest')
    assert.ok(resolve(source) === source && Object.values(roots).some(path => source.startsWith(path + sep)))
    assert.ok(file === `verified-${index}.sqlite` && sha(digest) && contents[file] === digest, '数据库摘要不符')
    expected.add(file)
    if (contents[file + '-shm']) expected.add(file + '-shm')
  }
  assert.deepEqual(Object.keys(contents), [...expected].sort(), '备份材料不完整或留有额外文件')
}

// Only the deployer registers a just-verified record. Bind the exact bytes to
// the original directory, not to live data or targets of archived plugin links.
function inspect(record, register, scanned) {
  assert.ok(managed.test(basename(record)), '不是受管备份')
  const identity = directory(record), createdAt = new Date(Number(BigInt(identity[2]) / 1000000n)).toISOString()
  assert.equal(directory(dirname(record))[0], identity[0])
  const { bytes, safe } = scanned ?? scan(record, identity[0])
  assert.ok(safe, '异主、硬链接或特殊文件')
  const file = join(record, 'seal.json')
  const contents = Object.create(null)
  for (const name of fs.readdirSync(record).sort()) {
    const path = join(record, name), stat = fs.lstatSync(path)
    assert.ok(name === 'previous.app' || rootName.test(name) ? stat.isDirectory() : stat.isFile())
    if (name !== 'seal.json' && name !== 'KEEP') contents[name] = digest(path)
  }
  const snapshot = json(join(record, 'snapshot.json')), success = json(join(record, 'success.json'))
  validate(snapshot, success, contents)
  const seal = { identity, createdAt, checksum: hash([record, identity, createdAt, contents]) }
  if (register) {
    fs.writeFileSync(file, JSON.stringify(seal) + '\n', { flag: 'wx', mode: 0o600, flush: true })
    return
  }
  assert.deepEqual(json(file), seal, '备份身份或内容不符')
  const { builds, app, installedDigest, reusedBytes } = snapshot
  return { name: basename(record), createdAt, bytes, app, installedDigest, product: success.product,
    previous: builds.old, ...builds.new, reusedBytes }
}

export function seal(record) { inspect(record, true) }
export function check(record) { return inspect(record, false) }

// Deployments are serialized. Birth time is part of the seal and, unlike
// directory mtime, does not change when a KEEP marker is added or removed.
function entries(parent) {
  directory(parent)
  return fs.readdirSync(parent).filter(name => name !== 'olumi-deploy.lock').sort()
    .map(name => {
      const path = join(parent, name)
      return { name, path, time: fs.lstatSync(path, { bigint: true }).birthtimeNs }
    }).sort((a, b) => Number(b.time - a.time))
}

export function latest(parent) {
  for (const { name, path } of entries(parent)) {
    if (!managed.test(name)) continue
    try { check(path); return path } catch { /* Skip unsealed or changed records. */ }
  }
}

const sum = items => items.reduce((bytes, item) => bytes + (item.bytes ?? 0), 0)

function catalog(parent) {
  const root = directory(parent)
  const references = new Set(), stamps = new Map()
  let uncertain = false
  const records = entries(parent).map(({ path, name }) => {
    let scanned
    try {
      scanned = scan(path, root[0], references)
      stamps.set(name, scanned.stamp)
      const info = inspect(path, false, scanned), reasons = []
      if (fs.lstatSync(join(path, 'KEEP'), { throwIfNoEntry: false })) reasons.push('手工 KEEP')
      return { ...info, reasons }
    } catch {
      if (!scanned) uncertain = true
      return { name, bytes: scanned?.bytes ?? null, reasons: [managed.test(name) ? '未收尾或完整性异常' : '旧版、插件或非受管项'] }
    }
  })
  return { root, records, uncertain, references, stamps }
}

// A missing or damaged installation must not prevent finding a recovery point.
export function list(parent) {
  const { records } = catalog(parent)
  return { records, totalBytes: sum(records) }
}

function plan(parent, app) {
  const installed = fs.lstatSync(app, { throwIfNoEntry: false }) && directory(app)
  const current = installed && digest(app)
  const { root, records, uncertain, references, stamps } = catalog(parent)
  for (const record of records) if (record.app && record.app !== app) record.reasons.push('其他安装路径')
  const valid = records.filter(record => record.app === app)
  const rollback = valid.find(record => record.installedDigest === current)
  for (const record of valid.slice(0, 3)) record.reasons.push('最近三次成功')
  if (rollback) rollback.reasons.push('当前可回退版本')
  else for (const record of valid) record.reasons.push('无法确定当前版本')
  for (const record of valid) {
    if (uncertain) record.reasons.push('引用不明')
    if (references.has(record.name)) record.reasons.push('被引用')
  }
  const pending = valid.filter(record => !record.reasons.length), details = []
  try {
    if (pending.length && occupied(pending.map(item => join(parent, item.name)), details).length) {
      const busy = new Set(details.map(item => basename(item.root)))
      for (const item of pending) if (busy.has(item.name)) item.reasons.push('占用中')
    }
  } catch { for (const item of pending) item.reasons.push('无法确定占用') }
  const targets = records.filter(record => !record.reasons.length)
  const token = installed ? hash([parent, root, app, installed, current, records, [...stamps]]) : null
  const result = { token, records, candidates: targets.map(item => item.name), candidateBytes: sum(targets), totalBytes: sum(records) }
  return { result, stamps, root }
}

export function preview(parent, app) { return plan(parent, app).result }

// The caller holds the deployment lock throughout. Never remove a path from
// caller input; isolate each verified inode first. On failure leave it for review.
export function rotate(parent, app, token) {
  const { result, stamps, root } = plan(parent, app)
  assert.ok(result.token, '应用不在原位，不能轮换')
  assert.equal(token, result.token, '预览已过期，请重新核对')
  if (!result.candidates.length) return []
  assert.deepEqual(directory(parent), root)
  const staging = fs.mkdtempSync(join(parent, '.olumi-rotation-'))
  for (const name of result.candidates) {
    const source = join(parent, name), target = join(staging, name)
    const identity = directory(source)
    assert.equal(scan(source, root[0]).stamp, stamps.get(name), '预览后材料发生变化')
    fs.renameSync(source, target)
    assert.deepEqual(directory(target), identity)
    assert.ok(!occupied([target]).length, '备份已被占用')
    const { stamp, safe } = scan(target, root[0])
    assert.ok(safe && stamp === stamps.get(name), '隔离后材料发生变化')
    fs.rmSync(target, { recursive: true })
  }
  fs.rmdirSync(staging)
  return result.candidates
}
