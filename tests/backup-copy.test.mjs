import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { copyRoot } from '../scripts/backup-copy.mjs'

const mac = process.platform === 'darwin'

function fixture(t) {
  const prefix = join(fs.realpathSync(tmpdir()), 'olumi-copy-'), root = fs.mkdtempSync(prefix)
  t.after(() => {
    assert.ok(root.startsWith(prefix) && fs.realpathSync(root) === root)
    fs.rmSync(root, { recursive: true })
  })
  const source = join(root, 'data'), first = join(root, 'first'), next = join(root, 'next')
  fs.mkdirSync(source)
  return { source, first, next }
}

test('reuse unchanged plugin data without depending on the source or first backup', { skip: !mac }, t => {
  const { source, first, next } = fixture(t)
  const file = 'node_modules/pkg/index.js'
  fs.mkdirSync(join(source, 'node_modules/pkg'), { recursive: true })
  fs.writeFileSync(join(source, file), 'module')
  fs.writeFileSync(join(source, 'cache'), 'old')
  fs.utimesSync(join(source, 'cache'), 1000, 1000)
  fs.writeFileSync(join(source, 'obsolete'), 'remove')
  assert.equal(copyRoot(source, first, undefined, []).reusedBytes, 0)
  fs.writeFileSync(join(source, 'cache'), 'new')
  fs.utimesSync(join(source, 'cache'), 1000, 1000)
  fs.unlinkSync(join(source, 'obsolete'))
  fs.writeFileSync(join(source, 'added'), 'added')
  assert.equal(copyRoot(source, next, first, []).reusedBytes, 6)
  assert.equal(fs.readFileSync(join(first, 'cache'), 'utf8'), 'old')
  assert.equal(fs.readFileSync(join(next, 'cache'), 'utf8'), 'new')
  assert.equal(fs.readFileSync(join(next, 'added'), 'utf8'), 'added')
  assert.equal(fs.existsSync(join(next, 'obsolete')), false)
  fs.writeFileSync(join(source, file), 'live')
  assert.equal(fs.readFileSync(join(first, file), 'utf8'), 'module')
  fs.writeFileSync(join(first, file), 'other')
  assert.equal(fs.realpathSync(first), first)
  fs.rmSync(first, { recursive: true })
  assert.equal(fs.readFileSync(join(next, file), 'utf8'), 'module')
})

test('only historical databases are eligible for reuse, not active databases or sidecars', { skip: !mac }, t => {
  const { source, first, next } = fixture(t)
  const files = ['state.db', 'state.db-wal', 'state.db-shm', 'state.db-journal']
  fs.mkdirSync(join(source, 'archive'))
  for (const name of files) {
    fs.writeFileSync(join(source, name), 'active')
    fs.writeFileSync(join(source, 'archive', name), 'old')
  }
  const databases = [join(source, 'state.db')]
  copyRoot(source, first, undefined, databases)
  assert.equal(copyRoot(source, next, first, databases).reusedBytes, 12)
  for (const name of files) {
    assert.equal(fs.readFileSync(join(next, name), 'utf8'), 'active')
    assert.equal(fs.readFileSync(join(next, 'archive', name), 'utf8'), 'old')
  }
})

test('refresh file and directory metadata even when reusing read-only contents', { skip: !mac }, t => {
  const { source, first, next } = fixture(t)
  const attr = (...args) => execFileSync('/usr/bin/xattr', args, { encoding: 'utf8' }).trim()
  const file = join(source, 'pkg/bin')
  fs.mkdirSync(join(source, 'pkg'))
  fs.writeFileSync(file, 'exe')
  attr('-w', 'test.stale', 'old', file)
  fs.chmodSync(file, 0o440)
  copyRoot(source, first, undefined, [])
  fs.chmodSync(file, 0o750)
  attr('-d', 'test.stale', file)
  for (const path of [source, join(source, 'pkg'), file]) {
    fs.chmodSync(path, 0o750)
    attr('-w', 'test.custom', 'new', path)
    fs.utimesSync(path, 1000, 2000)
  }
  const previous = process.umask(0o077)
  try { assert.equal(copyRoot(source, next, first, []).reusedBytes, 3) }
  finally { process.umask(previous) }
  for (const path of [next, join(next, 'pkg'), join(next, 'pkg/bin')]) {
    const stat = fs.statSync(path)
    assert.equal(stat.mode & 0o777, 0o750)
    assert.equal(stat.mtimeMs, 2000000)
    assert.equal(attr('-p', 'test.custom', path), 'new')
  }
  assert.doesNotMatch(attr(join(next, 'pkg/bin')), /test\.stale/)
  assert.equal(attr('-p', 'test.stale', join(first, 'pkg/bin')), 'old')
})

test('never descend through old links; preserve new links as text and refuse existing output', t => {
  const { source, first, next } = fixture(t)
  const linked = join(source, 'pkg')
  fs.symlinkSync(source, linked)
  copyRoot(source, first, undefined, [])
  assert.equal(fs.readlinkSync(join(first, 'pkg')), source)
  fs.unlinkSync(linked)
  fs.mkdirSync(linked)
  fs.writeFileSync(join(source, 'data'), 'live')
  fs.writeFileSync(join(linked, 'data'), 'live')
  fs.symlinkSync('../missing', join(source, 'dangling'))
  fs.symlinkSync('..', join(linked, 'loop'))
  assert.equal(copyRoot(source, next, first, []).reusedBytes, 0)
  assert.equal(fs.readlinkSync(join(next, 'dangling')), '../missing')
  assert.equal(fs.readlinkSync(join(next, 'pkg/loop')), '..')
  assert.equal(fs.readFileSync(join(next, 'pkg/data'), 'utf8'), 'live')
  assert.throws(() => copyRoot(source, next, first, []), { code: 'EEXIST' })
  const redirected = join(first, 'pkg')
  assert.equal(copyRoot(source, join(next, 'fresh'), redirected, []).reusedBytes, 0)
})

test('do not clone an old file that aliases watched data', t => {
  const { source, first, next } = fixture(t)
  fs.mkdirSync(first)
  fs.writeFileSync(join(source, 'asset'), 'same')
  fs.linkSync(join(source, 'asset'), join(first, 'asset'))
  assert.equal(copyRoot(source, next, first, []).reusedBytes, 0)
  fs.writeFileSync(join(next, 'asset'), 'edit')
  assert.equal(fs.readFileSync(join(source, 'asset'), 'utf8'), 'same')
})

test('a redirected backup parent cannot supply a clone after selection', { skip: !mac }, t => {
  const { source, first, next } = fixture(t)
  fs.writeFileSync(join(source, 'asset'), 'same')
  fs.mkdirSync(join(source, 'prior'))
  fs.writeFileSync(join(source, 'prior/asset'), 'same')
  fs.symlinkSync(source, first)
  assert.equal(copyRoot(source, next, join(first, 'prior')).reusedBytes, 0)
})

test('ordinary and incremental copies leave the monitored root quiet', { skip: !mac }, async t => {
  const { source, first, next } = fixture(t)
  const db = join(source, 'state.db')
  fs.writeFileSync(db, 'active')
  fs.writeFileSync(join(source, 'asset'), 'same')
  fs.symlinkSync('asset', join(source, 'link'))
  const events = []
  const monitor = fs.watch(source, { recursive: true }, (type, path) => events.push([type, path]))
  try {
    await delay(500)
    events.length = 0
    const previous = process.umask(0o077)
    try {
      copyRoot(source, first, undefined, [db])
      assert.equal(copyRoot(source, next, first, [db]).reusedBytes, 4)
    } finally { process.umask(previous) }
    await delay(500)
    assert.deepEqual(events, [])
    for (const path of ['', 'state.db', 'asset', 'link']) {
      const mode = fs.lstatSync(join(source, path)).mode
      assert.equal(fs.lstatSync(join(first, path)).mode, mode)
      assert.equal(fs.lstatSync(join(next, path)).mode, mode)
    }
  } finally { monitor.close() }
})
