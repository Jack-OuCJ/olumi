import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { existsSync } from 'node:fs'
import { it } from 'vitest'
import { createBackend } from '../src/python.ts'

const signal = new AbortController().signal

it('resolves an aliased Python call after a non-BMP character across modules', async () => {
  const backend = createBackend()
  try {
    const files = new Map([
      ['store.py', 'def save(value: str) -> str:\n    return value\n'],
      ['app.py', 'from store import save as persist\nprint("🍊", persist("好"))\n'],
    ])
    const result = await backend.query(files, { action: 'definition', path: 'app.py', line: 2, column: 13 }, signal)
    assert.equal(result.status, 'ok')
    assert.deepEqual(result.hits, [{ path: 'store.py', line: 1, column: 5, endLine: 1, endColumn: 9, kind: 'definition' }])
  } finally {
    await backend.dispose()
  }
}, 15_000)

it('follows Pyright references through import aliases without matching shadowed names', async () => {
  const backend = createBackend()
  try {
    const files = new Map([
      ['store.py', 'def save() -> None: ...\n'],
      ['app.py', 'from store import (save as persist,)\npersist()\ndef unrelated(persist):\n    persist()\n'],
      ['other.py', 'from store import save\nsave()\n'],
    ])
    for (const position of [{ path: 'store.py', line: 1, column: 5 }, { path: 'app.py', line: 2, column: 1 }]) {
      const result = await backend.query(files, { action: 'references', ...position }, signal)
      assert.equal(result.status, 'ok')
      assert.deepEqual(result.hits.map(h => `${h.kind}:${h.path}:${h.line}:${h.column}`).sort(), [
        'definition:store.py:1:5', 'reference:app.py:1:20', 'reference:app.py:1:28', 'reference:app.py:2:1',
        'reference:other.py:1:19', 'reference:other.py:2:1',
      ])
    }
    const implementation = await backend.query(files, { action: 'implementations', path: 'store.py', line: 1, column: 5 }, signal)
    assert.equal(implementation.status, 'unsupported')
    assert.match(implementation.reason!, /Pyright/)
  } finally {
    await backend.dispose()
  }
}, 15_000)

it('pulls diagnostics for the current version after edits to a dependency and the caller', async () => {
  const backend = createBackend()
  try {
    const files = new Map([
      ['api.py', 'def save(value): pass\n'],
      ['api.pyi', 'def save(value: str) -> None: ...\n'],
      ['use.py', 'from api import save\nsave(0)\n'],
    ])
    const query = () => backend.query(files, { action: 'diagnostics', path: 'use.py', line: 1, column: 1 }, signal)
    const error = await query()
    assert.equal(error.status, 'ok')
    assert.equal(error.hits.length, 1)
    const { message, ...details } = error.hits[0]!
    assert.match(message!, /str/)
    assert.deepEqual(details, {
      kind: 'diagnostic', path: 'use.py', line: 2, column: 6, endLine: 2, endColumn: 7,
      severity: 'error', source: 'Pyright', code: 'reportArgumentType',
    })
    files.set('api.pyi', 'def save(value: int) -> None: ...\n')
    assert.deepEqual(await query(), { status: 'ok', hits: [] })
    files.set('use.py', 'from api import save\nsave("bad")\n')
    assert.equal((await query()).hits[0]?.code, 'reportArgumentType')
    files.set('use.py', 'from api import save\nsave(1)\n')
    assert.deepEqual(await query(), { status: 'ok', hits: [] })
  } finally {
    await backend.dispose()
  }
}, 15_000)

it('forgets deleted modules and resolves their replacements after a rename', async () => {
  const backend = createBackend()
  try {
    const files = new Map([['api.py', 'def save(): pass\n'], ['use.py', 'from api import save\nsave()\n']])
    const query = () => backend.query(files, { action: 'definition', path: 'use.py', line: 2, column: 1 }, signal)
    assert.equal((await query()).hits[0]?.path, 'api.py')
    files.delete('api.py')
    assert.deepEqual((await query()).hits, [])
    files.set('replacement.py', '\ndef save(): pass\n')
    files.set('use.py', 'from replacement import save\nsave()\n')
    assert.deepEqual((await query()).hits, [{ kind: 'definition', path: 'replacement.py', line: 2, column: 5, endLine: 2, endColumn: 9 }])
  } finally {
    await backend.dispose()
  }
}, 15_000)

it('honors safe root settings but not project-provided search paths, includes or diagnostic overrides', async () => {
  const backend = createBackend()
  try {
    const files = new Map([
      ['use.py', 'def save(value):\n    return value\n'],
      ['pyproject.toml', '[tool.pyright]\ntypeCheckingMode = "strict"\n[other]\ntypeCheckingMode = "off"\n'],
    ])
    const query = () => backend.query(files, { action: 'diagnostics', path: 'use.py', line: 1, column: 1 }, signal)
    assert.ok((await query()).hits.some(h => h.code === 'reportMissingParameterType'))
    files.set('pyrightconfig.json', '{"typeCheckingMode":"basic"}')
    assert.deepEqual(await query(), { status: 'ok', hits: [] })
    files.set('pyrightconfig.json', JSON.stringify({
      typeCheckingMode: 'strict', ignore: ['.'], reportMissingParameterType: false,
      extends: '../outside', include: ['../outside'], extraPaths: ['../../'],
    }))
    assert.ok((await query()).hits.some(h => h.code === 'reportMissingParameterType'))
    files.set('pyrightconfig.json', '{')
    assert.equal((await query()).status, 'not_ready')
  } finally {
    await backend.dispose()
  }
}, 15_000)

it('interrupts a live query and reaps its private process and files before retrying', async () => {
  const backend = createBackend()
  const files = new Map([['use.py', 'x: int = 0\n']])
  const query = (signal: AbortSignal) => backend.query(files, { action: 'diagnostics', path: 'use.py', line: 1, column: 1 }, signal)
  const children: ChildProcess[] = []
  const observe = (event: unknown) => {
    const child = (event as { process: ChildProcess }).process
    child.once('spawn', () => {
      if (child.spawnargs.some(arg => arg.endsWith('langserver.index.js'))) children.push(child)
    })
  }
  subscribe('child_process', observe)
  try {
    assert.deepEqual(await query(signal), { status: 'ok', hits: [] })
    const controller = new AbortController()
    const pending = query(controller.signal)
    controller.abort()
    await assert.rejects(pending, { name: 'AbortError' })
    assert.equal(children.length, 1)
    const first = children[0]!
    const mirror = first.spawnargs.find(arg => arg.startsWith('--allow-fs-read=') && arg.includes('olumi-pyright-'))!
    assert.ok(mirror)
    assert.equal(existsSync(mirror.slice('--allow-fs-read='.length)), false)
    assert.ok(first.signalCode || first.exitCode !== null)
    assert.deepEqual(await query(signal), { status: 'ok', hits: [] })
    assert.equal(children.length, 2)
  } finally {
    unsubscribe('child_process', observe)
    await backend.dispose()
  }
  for (const child of children) assert.ok(child.signalCode || child.exitCode !== null)
}, 15_000)
