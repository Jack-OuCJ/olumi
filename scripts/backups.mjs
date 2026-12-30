import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { check, list, preview, rotate } from './backup-rotation.mjs'

function owner(path) {
  const stat = fs.lstatSync(path)
  assert.ok(stat.isDirectory() && fs.realpathSync(path) === path && stat.uid === process.getuid() && !(stat.mode & 0o022),
    '备份目录必须由本人拥有且不可重定向或由他人写入')
}

// Manual maintenance and deployment mutate the same records. Never steal a
// stale lock, or remove a replacement when unwinding a failed transaction.
export async function withBackupLock(parent, reason, action) {
  owner(dirname(parent)); owner(parent)
  const guard = join(parent, 'olumi-deploy.lock')
  const fd = fs.openSync(guard, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, `${process.pid}\n${reason}\n`)
    return await action()
  } finally {
    try {
      owner(parent)
      const held = fs.fstatSync(fd), current = fs.lstatSync(guard)
      assert.ok(current.dev === held.dev && current.ino === held.ino, '部署锁已被替换')
      fs.unlinkSync(guard)
    } finally { fs.closeSync(fd) }
  }
}

async function maintenance([command, value, ...rest]) {
  const home = homedir(), parent = join(home, '.dsh/backups'), app = join(home, 'Applications/olumi.app')
  for (const path of [dirname(parent), parent]) {
    if (command === 'list' && value === undefined && !fs.lstatSync(path, { throwIfNoEntry: false })) {
      return { records: [], totalBytes: 0 }
    }
    owner(path)
  }
  if (rest.length === 0) {
    if (value === undefined && command === 'list') return list(parent)
    if (value === undefined && command === 'preview') return preview(parent, app)
    if ((command === 'check' || command === 'keep') && /^olumi-v2-[a-f0-9-]{36}$/.test(value)) {
      const record = join(parent, value)
      if (command === 'check') return check(record)
      return withBackupLock(parent, command, () => {
        check(record)
        fs.writeFileSync(join(record, 'KEEP'), '', { flag: 'wx', mode: 0o600 })
        return { kept: value }
      })
    }
    if (command === 'apply' && /^[a-f0-9]{64}$/.test(value)) {
      return withBackupLock(parent, command, () => ({ removed: rotate(parent, app, value) }))
    }
  }
  throw Error('用法：backups list | preview | check <目录名> | keep <目录名> | apply <预览摘要>')
}

if (import.meta.main) {
  try {
    assert.equal(process.platform, 'darwin', '仅支持 macOS')
    console.log(JSON.stringify(await maintenance(process.argv.slice(2)), null, 2))
  } catch (error) {
    console.error('备份操作已停止，请重新核对现场。', error.message.split('\n')[0])
    process.exitCode = 1
  }
}
