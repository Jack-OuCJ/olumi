// Test Agent authority and lifecycle through the same tool dispatch used by models.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function failures(t, { ctx, home, create, child, call, invoke }) {
  const workspace = join(home, 'faults')
  await mkdir(workspace)
  const main = join(workspace, 'main.ts')
  const lib = join(workspace, 'secret.ts')
  await writeFile(main, 'import {save} from "./secret"\nsave()')
  await writeFile(lib, 'export function save() { return "CANARY" }')
  const agent = await create(t, workspace)
  const delegated = await child(t, agent)
  const args = { file_path: 'main.ts', line: 2, column: 1, include_body: true }
  const workers = []
  const record = worker => { if (worker.threadName === 'olumi-analysis') workers.push(worker) }
  process.on('worker', record)
  t.after(() => process.off('worker', record))
  await t.test('foreign hosts are rejected before touching local source', async () => {
    const { executeDefinitionFixture } = await import('@deepseek-ai/dsh-tool-testkit')
    for (const name of ['code_outline', 'code_symbol', 'ast_grep', 'code_references', 'code_diagnostics']) {
      const origin = ctx.tools.getRegistration(name, agent)
      const result = await executeDefinitionFixture(ctx, { ...origin, origin, resolveHost: () => ({ id: 'remote-ci', cwd: workspace }) }, {
        name, arguments: args, agent, callId: randomUUID(), signal: AbortSignal.timeout(3000),
      })
      assert.equal(result.error?.info?.code, 'HOST_UNSUPPORTED', JSON.stringify(result.content))
    }
    assert.equal(workers.length, 0)
  })
  await t.test('provider denial prevents initialization and an edit mid-flight suppresses stale results', async t => {
    const fs = agent.ctx.get('fs')
    const original = fs.readBytes.bind(fs)
    const read = t.mock.method(fs, 'readBytes', async (target, ...params) => {
      if (fs.processPath(target) === lib) throw new Error('access denied: secret.ts CANARY')
      return original(target, ...params)
    })
    const denied = await invoke(agent, 'code_symbol', args)
    assert.equal(denied.status, 'failed')
    assert.doesNotMatch(JSON.stringify(denied), /secret|CANARY/u)
    assert.equal(workers.length, 0)
    read.mock.restore()
    const launched = once(process, 'worker', { signal: AbortSignal.timeout(5000) })
    const pending = invoke(agent, 'code_symbol', args)
    await launched
    await writeFile(lib, 'export function save() { return 43 }')
    assert.equal((await pending).status, 'retry')
    const fresh = await invoke(agent, 'code_symbol', args)
    assert.equal(fresh.results[0]?.body, 'export function save() { return 43 }')
    const blocked = t.mock.method(fs, 'readBytes', async () => { throw new Error('CANARY') })
    assert.equal((await invoke(agent, 'code_symbol', args)).status, 'failed')
    blocked.mock.restore()
  })
  await t.test('aborting an in-flight request leaves other owners usable, even after a crash', async () => {
    await workers.at(-1).terminate()
    const controller = new AbortController()
    const launched = once(process, 'worker', { signal: AbortSignal.timeout(5000) })
    const pending = call(agent, 'code_symbol', args, controller.signal)
    await launched
    const survivor = invoke(delegated, 'code_symbol', args)
    controller.abort()
    const aborted = await pending
    assert.ok(aborted.isError || aborted.value.status === 'cancelled')
    assert.equal((await survivor).results[0]?.body, 'export function save() { return 43 }')
    assert.equal((await invoke(agent, 'grep', { pattern: 'return 43' })).matches.length, 1)
  })
}
