import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'

export class QuitTimeout extends Error {}

// The old Desktop refuses read-only status during quit confirmation. A return
// to ready means the quit was abandoned. A closed socket is NOT proof of exit.
export async function waitForOwner(observer, timeout = 120_000) {
  const deadline = performance.now() + timeout
  let pending = false
  while (performance.now() < deadline) {
    if (observer.poll()) return
    const state = await observer.status()
    if (state === 'busy' || state === 'closing') pending = true
    else if (state !== 'ready') throw Error('退出状态未知')
    else if (pending) throw Error('退出已取消，已停止等待')
    await delay(150)
  }
  if (pending) throw Error('等待已达时限，退出状态未确认，保留现场')
  throw new QuitTimeout('未在时限内完成退出，已停止等待')
}

// Darwin <sys/event.h>: kevent64_s, EVFILT_PROC, EV_ADD|EV_ONESHOT,
// NOTE_EXIT|NOTE_EXITSTATUS. Bind before asking the owner to quit. In
// particular, reject a Host killed by the old app's own escalation timer.
export function observeExits(koffi, pids) {
  const lib = koffi.load(null)
  const kevent = lib.func('int kevent64(int, void *, int, void *, int, unsigned int, void *)')
  const queue = lib.func('int kqueue()')()
  assert.ok(queue >= 0, '不能监测退出')
  const remaining = new Set(pids), zero = Buffer.alloc(16), event = Buffer.alloc(48)
  const close = () => fs.closeSync(queue)
  try {
    for (const pid of remaining) {
      const watch = Buffer.alloc(48)
      watch.writeBigUInt64LE(BigInt(pid)); watch.writeInt16LE(-5, 8)
      watch.writeUInt16LE(0x11, 10); watch.writeUInt32LE(0x84000000, 12)
      assert.equal(kevent(queue, watch, 1, null, 0, 0, null), 0, '不能绑定目标进程')
    }
  } catch (error) { close(); throw error }
  function poll() {
    while (remaining.size) {
      const count = kevent(queue, null, 0, event, 1, 0, zero)
      if (count === 0) return false
      assert.ok(count === 1 && !(event.readUInt16LE(10) & 0x4000) && event.readUInt32LE(12) === 0x84000000
        && remaining.delete(Number(event.readBigUInt64LE())), '退出事件不明')
      assert.equal(event.readBigInt64LE(16), 0n, '主程序或 Host 非正常退出')
    }
    return true
  }
  return { poll, close }
}

export function writers(paths, details = []) {
  return openProcesses(paths, details, true)
}

// Removal must also respect readers and working directories.
export function occupied(paths, details = []) {
  return openProcesses(paths, details, false)
}

// Keep an open canary so a missing/incomplete lsof response cannot look idle.
function openProcesses(paths, details, writableOnly) {
  const fd = fs.openSync(import.meta.filename, 'r')
  try {
    const result = execFileSync('/usr/sbin/lsof', ['-nP', '-u', String(process.getuid()), '-Fpftan0'], {
      encoding: 'utf8', timeout: 15_000, maxBuffer: 64 * 1024 * 1024, env: {}, stdio: 'pipe',
    })
    const found = new Set()
    let pid, descriptor, type, mode, canary = false
    for (const field of result.split('\0')) {
      const value = field.replace(/^\n/, '')
      if (value.startsWith('p')) pid = Number(value.slice(1))
      if (value.startsWith('f')) { descriptor = value.slice(1); mode = type = undefined }
      if (value.startsWith('t')) type = value.slice(1)
      if (value.startsWith('a')) mode = value.slice(1)
      if (!value.startsWith('n/')) continue
      const file = value.slice(1)
      if (pid === process.pid && file === import.meta.filename && mode === 'r') canary = true
      // A process's working directory has a blank access field. Ignore only
      // this record, not other descriptors (including WALs) of the same PID.
      if (writableOnly && (mode === 'r' || (descriptor === 'cwd' && type === 'DIR' && mode === ' '))) continue
      const root = paths.find(path => file === path || file.startsWith(path + '/'))
      if (!root) continue
      found.add(pid)
      details.push({ pid, descriptor, mode, root, file })
    }
    assert.ok(canary, '无法核实写入进程')
    return [...found]
  } finally { fs.closeSync(fd) }
}

// Only before the cold copy. Once it starts even one busy sample is fatal.
export async function waitForRelease(paths, interval = 750) {
  for (let sample = 1; ; sample++) {
    const details = []
    writers(paths, details)
    if (!details.length || sample === 4) return details
    await delay(interval)
  }
}
