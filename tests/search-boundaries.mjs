import assert from 'node:assert/strict'
import { mkdir, writeFile, symlink, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { subscribe, unsubscribe } from 'node:diagnostics_channel'
import { join } from 'node:path'

export async function regress(t, { ctx, home, create, invoke, call }) {
  const dir = join(home, 'isolated-reads')
  await mkdir(dir)
  const agent = await create(t, dir)
  const fs = agent.ctx.get('fs')
  const file = join(dir, 'denial.ts')
  const outline = () => invoke(agent, 'code_outline', { file_path: 'denial.ts' })
  await t.test('no analyzer sees bytes redirected after the provider stat', async () => {
    const outside = join(home, 'forbidden.ts')
    await writeFile(outside, 'function CANARY() {}')
    await writeFile(file, 'function safe() {}')
    const workers = []
    const launched = worker => { if (worker.threadName === 'olumi-analysis') workers.push(worker) }
    process.on('worker', launched)
    let swapped = false
    fs.internals.inspectReadBytesAfterStat = async path => {
      if (path !== file || swapped) return
      await rename(file, `${file}.saved`)
      await symlink(outside, file)
      swapped = true
    }
    try {
      const result = await outline()
      assert.ok(swapped)
      assert.doesNotMatch(JSON.stringify(result), /CANARY|forbidden/u)
      assert.equal(workers.length, 0)
    } finally {
      delete fs.internals.inspectReadBytesAfterStat
      process.off('worker', launched)
      if (swapped) { await unlink(file); await rename(`${file}.saved`, file) }
    }
  })
  await t.test('bound concurrent reads before collecting snapshots', async t => {
    const read = fs.readBytes.bind(fs)
    const gate = Promise.withResolvers()
    let reading = 0
    const blocked = t.mock.method(fs, 'readBytes', async (...args) => {
      reading++
      await gate.promise
      return read(...args)
    })
    const requests = Array.from({ length: 12 }, outline)
    try {
      const first = await Promise.race([...requests, new Promise(resolve => setTimeout(resolve, 500, null))])
      assert.ok(reading <= 4, `unbounded concurrent reads: ${reading}`)
      assert.equal(first?.status, 'not_ready')
    } finally {
      gate.resolve()
      await Promise.all(requests)
      blocked.mock.restore()
    }
  })
  await t.test('stale continuation never reports a clean file when errors remain', async () => {
    const error = 'const a: number = false'
    await writeFile(file, error + '\nconst b: number = false')
    const diagnostics = offset => invoke(agent, 'code_diagnostics', { file_path: 'denial.ts', offset, limit: 1 })
    const first = await diagnostics(0)
    assert.equal(first.next_offset, 1)
    await writeFile(file, error)
    assert.equal((await diagnostics(first.next_offset)).status, 'retry')
    assert.equal((await diagnostics(0)).results.length, 1)
  })
  await t.test('first-line columns match read after a UTF-8 BOM', async () => {
    await writeFile(file, '\ufefffunction good() {}')
    const { lines } = await invoke(agent, 'read', { file_path: 'denial.ts' })
    assert.equal((await outline()).results[0].column, lines[0].text.indexOf('good') + 1)
  })
  await unlink(file)
  await t.test('case-sensitive ignore exceptions do not restore a differently cased file', async () => {
    await writeFile(join(dir, 'KEEP.ts'), 'function victim() {}')
    await writeFile(join(dir, '.dshignore'), '*.ts\n!keep.ts\n')
    assert.deepEqual((await invoke(agent, 'code_symbol', { name: 'victim' })).results, [])
  })
  await t.test('NodeNext reads the current package module type', async () => {
    await unlink(join(dir, '.dshignore'))
    await writeFile(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { module: 'NodeNext', target: 'es2022' } }))
    await writeFile(file, 'export {}; await Promise.resolve()')
    for (const type of ['commonjs', 'module']) {
      await writeFile(join(dir, 'package.json'), JSON.stringify({ type }))
      const result = await invoke(agent, 'code_diagnostics', { file_path: 'denial.ts' })
      assert.equal(result.status, 'ok')
      assert.equal(result.results.some(d => d.code === 1309), type === 'commonjs', JSON.stringify(result))
    }
  })
  await t.test('close the mirror and server only after the last user leaves', async () => {
    await writeFile(join(dir, 'probe.py'), 'x: int = 1')
    const open = () => ctx.agents.create({ sessionId: randomUUID(), meta: { cwd: dir, agentPreset: 'standard' },
      setup: async scope => { await ctx.agentPresets.mount(scope, 'standard') } })
    const a = await open(), b = await open()
    const children = []
    const record = ({ process: child }) => child.once('spawn', () => {
      if (child.spawnargs.some(arg => arg.endsWith('langserver.index.js'))) children.push(child)
    })
    subscribe('child_process', record)
    try {
      for (const session of [a, b]) assert.equal((await invoke(session.agent, 'code_diagnostics', { file_path: 'probe.py' })).status, 'ok')
      assert.equal(children.length, 1)
      const [server] = children
      const mirror = server.spawnargs.find(x => x.startsWith('--allow-fs-read=') && x.includes('olumi-pyright-')).split('=')[1]
      await a.dispose()
      assert.ok(existsSync(mirror))
      await b.dispose()
      assert.ok(server.signalCode || server.exitCode !== null)
      assert.equal(existsSync(mirror), false)
    } finally {
      unsubscribe('child_process', record)
      await a.dispose()
      await b.dispose()
    }
  })
  await t.test('cancelled requests cannot stack snapshots behind a slow query', async t => {
    const queue = join(home, 'queue')
    await mkdir(queue)
    await writeFile(join(queue, 'test.py'), 'answer: int = 42')
    const first = await create(t, queue), other = await create(t, queue)
    const args = { file_path: 'test.py' }
    let server
    const record = ({ process: child }) => child.once('spawn', () => {
      if (child.spawnargs.some(arg => arg.endsWith('langserver.index.js'))) server = child
    })
    subscribe('child_process', record)
    try {
      assert.equal((await invoke(first, 'code_diagnostics', args)).status, 'ok')
    } finally {
      unsubscribe('child_process', record)
    }
    const reads = t.mock.method(fs, 'readBytes')
    // Both callers read asynchronously before enqueueing. Wait for the first
    // RPC on the wire so the cancellable caller cannot become the queue head.
    const sent = Promise.withResolvers()
    const write = server.stdin.write.bind(server.stdin)
    t.mock.method(server.stdin, 'write', (chunk, ...rest) => {
      const accepted = write(chunk, ...rest)
      if (String(chunk).includes('textDocument/diagnostic')) sent.resolve(true)
      return accepted
    })
    assert.ok(server.kill('SIGSTOP'))
    const running = invoke(first, 'code_diagnostics', args)
    try {
      assert.equal(await Promise.race([sent.promise, running]), true)
      for (let i = 0; i < 6; i++) {
        const queued = await call(other, 'code_diagnostics', args, AbortSignal.timeout(200))
        assert.ok(queued.isError || ['cancelled', 'not_ready'].includes(queued.value.status), JSON.stringify(queued.value))
      }
      assert.equal(reads.mock.callCount(), 4, 'one active plus at most three retained snapshots')
    } finally {
      server.kill('SIGCONT')
      assert.equal((await running).status, 'ok')
    }
    assert.equal((await invoke(other, 'code_diagnostics', args)).status, 'ok')
  })
}
