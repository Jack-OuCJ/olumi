import { Context } from '@deepseek-ai/cordis'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineContentToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import { createUserMessage, LlmAdapter, type GenerateOptions, type StreamChunk, type ToolCallId } from '@deepseek-ai/dsh-llm'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import { expect, it, onTestFinished } from 'vitest'

const agentOptions = { provider: 'controlled', model: 'normal', maxTokens: 2_000 }

class Controlled extends LlmAdapter {
  readonly order: string[] = []
  readonly normal: GenerateOptions[] = []
  usage?: number
  tool = false
  fail = false
  available = true
  toolUpdate?: 'in-history'
  inputModalities?: readonly ('image' | 'text')[]
  resolutionError?: Error
  readonly entered = Promise.withResolvers<undefined>()
  readonly resume = Promise.withResolvers<undefined>()
  hold?: 'ordinary' | 'summary'

  override async resolveModel(provider: string, model: string) {
    if (this.resolutionError) throw this.resolutionError
    return { provider, id: model, name: model,
      ...this.toolUpdate ? { toolUpdate: this.toolUpdate } : {},
      ...this.inputModalities ? { inputModalities: this.inputModalities } : {},
      ...this.available ? { context: { contextWindow: model === 'small' ? 10_000 : 100_000 } } : {} }
  }

  override async * stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    const summary = request.purpose === 'compaction'
    this.order.push(summary ? 'summary' : 'ordinary')
    if (!summary) this.normal.push(request)
    if (!summary) yield { type: 'block-start', index: 0, blockType: 'text' }
    if (this.hold === (summary ? 'summary' : 'ordinary')) {
      delete this.hold
      this.entered.resolve(undefined)
      await this.resume.promise
    }
    if (summary && this.fail) {
      yield { type: 'finish', reason: { kind: 'error', failure: { code: 'BAD_REQUEST', message: 'refused' } } }
      return
    }
    if (summary) yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: summary ? 'short checkpoint' : 'answered' } }
    if (!summary && this.usage) {
      yield { type: 'usage', usage: { inputTokens: this.usage - 1, outputTokens: 1 } }
      delete this.usage
    }
    if (!summary && this.tool) {
      this.tool = false
      yield { type: 'block-start', index: 1, blockType: 'tool-call' }
      yield { type: 'block-end', index: 1, block: { type: 'tool-call', id: brandString<ToolCallId>('once'), name: 'work', arguments: '{}' } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function fixture() {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  // The in-memory fixture has no persistence backend: acknowledge its writes at the store seam.
  const detachWriter = ctx.on('session/flush', () => Promise.resolve())
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(TokenMeter)
  const model = new Controlled()
  onTestFinished(() => { model.resume.resolve(undefined) })
  ctx.llm.registerAdapter(['controlled'], model)
  await ctx.plugin(BasicCompactionEngine, { headroomTokens: 4_000, minSummaryTokens: 1_024, quoteTokens: 100 })
  const first = await ctx.agents.create({ agentOptions })
  ctx.on('session/event', (session, event) => {
    if (session === first.agent.session && ['compaction/start', 'compaction/end', 'tool/result'].includes(event.type)) {
      model.order.push(event.type)
    }
  })
  return { ctx, first, model, agent: first.agent, detachWriter }
}

function threshold(agent: Agent, action?: 'retry' | { percent: number | null }) {
  return agentEvents(agent.ctx, agent).serial('olumi/threshold', { action })
}

function send(agent: Agent, text = 'fixture '.repeat(2_000)) {
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }))
  return agent.whenIdle()
}

const compact = ['compaction/start', 'summary', 'compaction/end']

it('report image-to-text projection only when the active route explicitly excludes images', async () => {
  const { agent, model } = await fixture()
  const pressure = () => agentEvents(agent.ctx, agent).serial('olumi/pressure', {})
  expect((await pressure())?.projectsImagesToText).toBe(false)
  model.inputModalities = ['text']
  expect((await pressure())?.projectsImagesToText).toBe(true)
  model.inputModalities = ['image', 'text']
  expect((await pressure())?.projectsImagesToText).toBe(false)
})

it.each([80, 280_000])('G2: a deferred %i-character schema does not discard provider usage', async (size) => {
  const { ctx, agent, model } = await fixture()
  model.toolUpdate = 'in-history'
  ctx.tools.register(defineContentToolFixture({
    name: 'later', description: 'x'.repeat(size), parameters: {}, deferLoading: true,
    async execute() { throw new Error('not requested') },
  }))
  model.usage = 70_000
  await send(agent)
  const pressure = await agentEvents(agent.ctx, agent).serial('olumi/pressure', {})
  expect(pressure?.deferred).toEqual(['later'])
  expect(pressure?.measurement).toMatchObject({ baseline: { kind: 'usage' }, totalTokens: 70_000 })
  await threshold(agent, { percent: 70 })
  await agent.whenIdle()
  expect(model.order).toEqual(['ordinary', ...compact])
  expect((await threshold(agent))?.used).toBeLessThan(70_000)
})

it('G2: estimates exclude unactivated tools without changing ordinary callers', async () => {
  const { ctx, agent, model } = await fixture()
  model.toolUpdate = 'in-history'
  ctx.tools.register(defineContentToolFixture({
    name: 'later', description: 'x'.repeat(12_000), parameters: {}, deferLoading: true,
    async execute() { throw new Error('not requested') },
  }))
  await send(agent)
  const pressure = await agentEvents(agent.ctx, agent).serial('olumi/pressure', {})
  expect(pressure?.measurement.baseline.kind).toBe('estimated')
  expect(pressure?.measurement.totalTokens).toBe(pressure?.measurement.surfaceTokens)
  expect(ctx.tokenMeter.measure(agent.session).totalTokens).toBeGreaterThan(7_000)
})

it('G1: a missing durability listener cannot acknowledge a policy or clear a confirmed policy', async () => {
  const { ctx, agent, detachWriter } = await fixture()
  await threshold(agent, { percent: 65 })
  detachWriter()
  expect(await ctx.sessions.flush(agent.session)).toBe(false)
  expect(await threshold(agent, { percent: 70 })).toMatchObject({ percent: 65, error: 'persistence' })
  expect(await threshold(agent, { percent: null })).toMatchObject({ percent: 65, error: 'persistence' })
  expect(await threshold(agent)).toMatchObject({ percent: 65 })
})

it('G6: a summary checkpoint without a storage acknowledgement keeps the session blocked', async () => {
  const { agent, model, detachWriter } = await fixture()
  model.usage = 70_000
  await send(agent)
  model.hold = 'summary'
  await threshold(agent, { percent: 70 })
  await model.entered.promise
  detachWriter()
  model.resume.resolve(undefined)
  await agent.whenIdle()
  expect(await threshold(agent)).toMatchObject({ status: 'blocked', error: 'failed', percent: 70 })
  expect(await threshold(agent, 'retry')).toMatchObject({ status: 'blocked', error: 'persistence' })
  expect(model.order).toEqual(['ordinary', ...compact])
})

it.each([70, null])('G3: resume the latest policy (%s) after unrelated maintenance without new input', async (percent) => {
  const { model, agent } = await fixture()
  model.usage = 70_000
  await send(agent)
  const release = Promise.withResolvers<undefined>()
  const maintenance = agent.runMaintenance(() => release.promise)
  try {
    expect(await threshold(agent, { percent: 80 })).toMatchObject({ status: 'pending' })
    expect(await threshold(agent, { percent })).toMatchObject({ percent, error: null })
    expect(model.order).toEqual(['ordinary'])
  } finally {
    release.resolve(undefined)
  }
  await maintenance
  await agent.whenIdle()
  expect(model.order).toEqual(percent === null ? ['ordinary'] : ['ordinary', ...compact])
  expect(await threshold(agent)).toMatchObject({ status: 'idle', error: null })
})

it.each([69_999, 70_000, 72_000])('G2: on save, compare %i tokens without rounding', async (usage) => {
  const { model, agent } = await fixture()
  model.usage = usage
  await send(agent)
  expect(await threshold(agent)).toMatchObject({ used: usage, window: 100_000 })
  await threshold(agent, { percent: 70 })
  await agent.whenIdle()
  expect(model.order).toEqual(usage < 70_000 ? ['ordinary'] : ['ordinary', ...compact])
  await send(agent, 'resume exactly once')
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
  expect(model.normal[1]?.messages.filter(m => m.content.some(b => b.type === 'text' && b.text === 'resume exactly once'))).toHaveLength(1)
})

it('G1: the current session alone retains its confirmed threshold until reset to Auto', async () => {
  const { ctx, agent, first } = await fixture()
  expect(await threshold(agent)).toMatchObject({ percent: null, status: 'idle' })
  expect(await threshold(agent, { percent: 70 })).toMatchObject({ percent: 70, error: null })
  const second = await ctx.agents.create({ agentOptions })
  expect(await threshold(second.agent)).toMatchObject({ percent: null })
  expect(await threshold(agent)).toMatchObject({ percent: 70 })
  const seed = agent.session.snapshotEvents()
  await first.dispose()
  const restored = await ctx.agents.createFromData(await ctx.sessionData.create(agent.id, undefined, { seed }), { agentOptions })
  expect(await threshold(restored.agent)).toMatchObject({ percent: 70 })
  expect(await threshold(restored.agent, { percent: null })).toMatchObject({ percent: null, error: null })
})

it('G7: rejects fractional or unsafe settings without replacing the confirmed policy', async () => {
  const { agent } = await fixture()
  await threshold(agent, { percent: 70 })
  for (const percent of [19, 96, 20.5]) {
    expect(await threshold(agent, { percent })).toMatchObject({ percent: 70, error: 'invalid' })
  }
  for (const percent of [20, 95]) {
    expect(await threshold(agent, { percent })).toMatchObject({ percent, error: null })
  }
  agent.model.select({ provider: 'controlled', model: 'small' })
  expect(await threshold(agent, { percent: 80 })).toMatchObject({ percent: 95, error: 'budget', maxPercent: 60, window: 10_000 })
})

it('G3: switching idle routes immediately reprices the retained history, even with no client', async () => {
  const { agent, model } = await fixture()
  await send(agent, 'fixture '.repeat(3_000))
  await threshold(agent, { percent: 50 })
  await agent.whenIdle()
  expect(model.order).toEqual(['ordinary'])
  agent.model.select({ provider: 'controlled', model: 'small' })
  await agent.whenIdle()
  expect(model.order).toEqual(['ordinary', ...compact])
  expect(await threshold(agent)).toMatchObject({ percent: 50, status: 'idle', window: 10_000, error: null })
})

it('G4: a stream finishes before the host checks pressure, with no follow-up or open panel', async () => {
  const { agent, model } = await fixture()
  model.hold = 'ordinary'
  model.usage = 75_000
  const turn = send(agent, 'fixture '.repeat(4_000))
  await model.entered.promise
  await threshold(agent, { percent: 70 })
  expect(model.order).toEqual(['ordinary'])
  model.resume.resolve(undefined)
  await turn
  expect(model.order).toEqual(['ordinary', ...compact])
  expect(await threshold(agent)).toMatchObject({ status: 'idle', error: null })
  expect(agent.session.snapshotEvents().filter(e => e.type === 'assistant/message')).toHaveLength(1)
})

it('G4/G6: wait for retry before the next tool step, without replaying work', async () => {
  const { agent, model, ctx } = await fixture()
  let calls = 0
  ctx.tools.register(defineContentToolFixture({
    name: 'work', description: 'one tool', parameters: {},
    async execute() { calls++; return [{ type: 'text', text: 'x'.repeat(1_993 * 4) }] },
  }))
  await threshold(agent, { percent: 70 })
  model.tool = true
  model.fail = true
  model.usage = 69_999
  const blocked = Promise.withResolvers<undefined>()
  const usage: number[] = []
  ctx.on('session/event', (_, event) => {
    if (event.type === 'assistant/message' || event.type === 'tool/result') {
      usage.push(ctx.tokenMeter.measure(agent.session).totalTokens)
    }
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:olumi/compaction' && Object.hasOwn(record.data as object, 'error')) blocked.resolve(undefined)
  })
  const turn = send(agent)
  await blocked.promise
  expect(usage).toEqual([69_999, 72_000])
  expect(await threshold(agent)).toMatchObject({ status: 'blocked', error: 'failed' })
  expect(model.order).toEqual(['ordinary', 'tool/result', ...compact])
  model.fail = false
  await Promise.all([threshold(agent, 'retry'), threshold(agent, 'retry')])
  await turn
  expect(calls).toBe(1)
  expect(model.order).toEqual(['ordinary', 'tool/result', ...compact, ...compact, 'ordinary'])
  expect(model.normal[1]?.messages.map(m => m.role)).toEqual(expect.arrayContaining(['assistant', 'tool']))
  expect(await threshold(agent)).toMatchObject({ status: 'idle', error: null })
})

it.each(['manual', 'threshold'])('G5: one idle transaction when %s is first, then release queued work once', async (first) => {
  const { agent, model, ctx } = await fixture()
  model.usage = 75_000
  // More than 5k must be removable from the provider's 75k usage anchor.
  await send(agent, 'fixture '.repeat(4_000))
  model.hold = 'summary'
  const manual = () => ctx.compaction.compactNow(agent, new AbortController().signal)
  const automatic = () => threshold(agent, { percent: 70 })
  const opening = first === 'manual' ? manual() : automatic()
  await model.entered.promise
  let joined
  try {
    joined = first === 'manual' ? automatic() : manual()
    await automatic()
    expect(await threshold(agent)).toMatchObject({ status: 'compacting' })
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'after' }] }))
    expect(model.order).toEqual(['ordinary', 'compaction/start', 'summary'])
  } finally {
    model.resume.resolve(undefined)
  }
  await Promise.all([opening, joined, agent.whenIdle()])
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
  expect(await threshold(agent)).toMatchObject({ status: 'idle', error: null })
})

function holdNextFlush(ctx: Context) {
  const writing = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const stop = ctx.on('session/flush', async () => {
    stop()
    writing.resolve(undefined)
    await finish.promise
  })
  return { writing, finish }
}

it.each([
  { timing: 'before', fault: 'throw' }, { timing: 'before', fault: 'missing' },
  { timing: 'during', fault: 'throw' }, { timing: 'during', fault: 'missing' },
])('G5/G6: a $fault checkpoint failure blocks a policy saved $timing manual compaction', async ({ timing, fault }) => {
  const { agent, model, ctx, detachWriter } = await fixture()
  model.usage = 75_000
  await send(agent, 'fixture '.repeat(4_000))
  if (timing === 'before') {
    await threshold(agent, { percent: 80 })
    await agent.whenIdle()
  }
  model.hold = 'summary'
  const manual = ctx.compaction.compactNow(agent, new AbortController().signal)
  await model.entered.promise
  if (timing === 'during') await threshold(agent, { percent: 70 })
  detachWriter()
  const detachFailure = fault === 'throw' ? ctx.on('session/flush', () => { throw new Error('disk unavailable') }) : undefined
  const blocked = Promise.withResolvers<undefined>()
  ctx.on('session/event', (_, event) => {
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:olumi/compaction' && Object.hasOwn(record.data as object, 'error')) blocked.resolve(undefined)
  })
  const turn = send(agent, 'queued')
  model.resume.resolve(undefined)
  await expect(manual).rejects.toMatchObject({ code: 'persistence' })
  await Promise.race([blocked.promise, turn])
  const status = await threshold(agent)
  expect(status?.used).toBeLessThan(70_000)
  expect(status).toMatchObject({ status: 'blocked', error: 'failed' })
  expect(await threshold(agent, 'retry')).toMatchObject({ status: 'blocked', error: 'persistence' })
  expect(model.order).toEqual(['ordinary', ...compact])
  detachFailure?.()
  const { writing, finish } = holdNextFlush(ctx)
  const retry = threshold(agent, 'retry')
  await writing.promise
  expect(model.order).toEqual(['ordinary', ...compact])
  finish.resolve(undefined)
  await Promise.all([retry, turn])
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
  expect(await threshold(agent)).toMatchObject({ status: 'idle', error: null })
})

it('G1: manual Auto compaction still permits an in-memory session without a writer', async () => {
  const { agent, model, ctx, detachWriter } = await fixture()
  detachWriter()
  await send(agent)
  await expect(ctx.compaction.compactNow(agent, new AbortController().signal)).resolves.not.toBeNull()
  expect(model.order).toEqual(['ordinary', ...compact])
  expect(await threshold(agent)).toMatchObject({ percent: null, status: 'idle', error: null })
})

it('G5: a failed manual summary cannot trigger a second attempt when an overlapping save commits', async () => {
  const { agent, model, ctx } = await fixture()
  model.usage = 75_000
  await send(agent, 'fixture '.repeat(4_000))
  model.hold = 'summary'
  model.fail = true
  const manual = ctx.compaction.compactNow(agent, new AbortController().signal)
  await model.entered.promise
  const { writing, finish } = holdNextFlush(ctx)
  const saving = threshold(agent, { percent: 70 })
  await writing.promise
  model.resume.resolve(undefined)
  await expect(manual).rejects.toMatchObject({ code: 'summary' })
  model.fail = false
  finish.resolve(undefined)
  await saving
  await agent.whenIdle()
  expect(model.order).toEqual(['ordinary', ...compact])
  expect(await threshold(agent)).toMatchObject({ percent: 70, status: 'blocked', error: 'failed' })
  const turn = send(agent, 'waiting')
  await threshold(agent, 'retry')
  await turn
  expect(model.order).toEqual(['ordinary', ...compact, ...compact, 'ordinary'])
})

it('G5: queued work above Auto waits for the concurrent policy confirmation', async () => {
  const { agent, model, ctx } = await fixture()
  model.usage = 91_000
  await send(agent, 'fixture '.repeat(13_000))
  model.hold = 'summary'
  model.fail = true
  const manual = ctx.compaction.compactNow(agent, new AbortController().signal)
  await model.entered.promise
  const { writing, finish } = holdNextFlush(ctx)
  const saving = threshold(agent, { percent: 70 })
  await writing.promise
  const entered = Promise.withResolvers<undefined>()
  ctx.on('agent/request-ready', () => { entered.resolve(undefined) }, { prepend: true })
  const turn = send(agent, 'after')
  model.resume.resolve(undefined)
  await expect(manual).rejects.toMatchObject({ code: 'summary' })
  await entered.promise
  finish.resolve(undefined)
  await saving
  expect(model.order).toEqual(['ordinary', ...compact])
  model.fail = false
  await threshold(agent, { percent: null })
  await turn
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
})

it.each([false, true])('G5: queued work shares the manual attempt (failed: %s)', async (fail) => {
  const { agent, model, ctx } = await fixture()
  model.usage = 75_000
  await send(agent)
  model.hold = 'summary'
  model.fail = fail
  const manual = ctx.compaction.compactNow(agent, new AbortController().signal)
  await model.entered.promise
  await threshold(agent, { percent: 70 })
  const blocked = Promise.withResolvers<undefined>()
  ctx.on('session/event', (_, event) => {
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:olumi/compaction' && Object.hasOwn(record.data as object, 'error')) blocked.resolve(undefined)
  })
  const turn = send(agent, 'waiting')
  model.resume.resolve(undefined)
  if (fail) await expect(manual).rejects.toMatchObject({ code: 'summary' })
  else await expect(manual).resolves.not.toBeNull()
  await blocked.promise
  expect(await threshold(agent)).toMatchObject({ status: 'blocked', error: fail ? 'failed' : 'insufficient' })
  expect(await threshold(agent, { percent: 70 })).toMatchObject({ status: 'blocked' })
  expect(model.order).toEqual(['ordinary', ...compact])
  await threshold(agent, { percent: 80 })
  await turn
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
})

it('G6: provider diagnostics do not reach pressure warnings or policy responses', async () => {
  const { agent, model, ctx } = await fixture()
  const warnings: string[] = []
  ctx.logger.warn = (message: string) => { warnings.push(message) }
  const marker = 'SYNTHETIC_PRIVATE_DIAGNOSTIC'
  model.resolutionError = new Error(marker)
  const response = await threshold(agent, { percent: 70 })
  expect(response).toMatchObject({ percent: null, error: 'unavailable' })
  expect(warnings.length).toBeGreaterThan(0)
  expect(JSON.stringify({ response, warnings })).not.toContain(marker)
})

it('G5/G6: recheck a threshold lowered during a summary and release once when raised', async () => {
  const { agent, model, ctx } = await fixture()
  model.usage = 75_000
  await send(agent, 'fixture '.repeat(4_000))
  model.hold = 'summary'
  await threshold(agent, { percent: 70 })
  await model.entered.promise
  await threshold(agent, { percent: 60 })
  model.resume.resolve(undefined)
  await agent.whenIdle()
  expect(await threshold(agent)).toMatchObject({ percent: 60, status: 'blocked', error: 'insufficient' })
  const entered = Promise.withResolvers<undefined>()
  ctx.on('agent/request-ready', () => { entered.resolve(undefined) }, { prepend: true })
  const turn = send(agent, 'waiting')
  await entered.promise
  expect(await threshold(agent)).toMatchObject({ status: 'blocked' })
  await threshold(agent, { percent: 80 })
  await turn
  expect(await threshold(agent)).toMatchObject({ percent: 80, status: 'idle', error: null })
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
})

it('G6: blocks on an unknown window and rebinds the pending request on retry', async () => {
  const { agent, model, ctx } = await fixture()
  await threshold(agent, { percent: 70 })
  model.available = false
  const blocked = Promise.withResolvers<undefined>()
  ctx.on('session/event', (_, event) => {
    if (pluginRecordOf(event)?.type === 'plugin:olumi/compaction') blocked.resolve(undefined)
  })
  const turn = send(agent)
  await blocked.promise
  expect(model.order).toEqual([])
  expect(await threshold(agent)).toMatchObject({ status: 'blocked', error: 'unavailable' })
  model.available = true
  await threshold(agent, 'retry')
  await turn
  expect(model.order).toEqual(['ordinary'])
  expect(model.normal[0]?.messages.filter(m => m.source?.kind === 'user')).toHaveLength(1)
}, 3000)

it.each([75_000, 85_000])('G6: insufficient reduction from %i cannot silently bypass the threshold', async (usage) => {
  const { agent, model, ctx } = await fixture()
  model.usage = usage
  await send(agent)
  await threshold(agent, { percent: 70 })
  await agent.whenIdle()
  expect(await threshold(agent)).toMatchObject({ status: 'blocked', error: 'insufficient', percent: 70 })
  const entered = Promise.withResolvers<undefined>()
  ctx.on('agent/request-ready', () => { entered.resolve(undefined) }, { prepend: true })
  const turn = send(agent, 'waiting')
  await entered.promise
  expect(await threshold(agent)).toMatchObject({ status: 'blocked', error: 'insufficient' })
  expect(model.order).toEqual(['ordinary', ...compact])
  await threshold(agent, { percent: null })
  await turn
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
})

it.each([true, false])('G6: a failed summary waits for the Auto save (committed: %s)', async (commit) => {
  const { agent, model, ctx } = await fixture()
  model.usage = 69_999
  await send(agent)
  await threshold(agent, { percent: 70 })
  model.hold = 'summary'
  model.fail = true
  const turn = send(agent, 'waiting')
  await model.entered.promise
  const writing = Promise.withResolvers<undefined>()
  const finish = Promise.withResolvers<undefined>()
  const failed = Promise.withResolvers<undefined>()
  const blocked = Promise.withResolvers<undefined>()
  ctx.on('session/event', (_, event) => {
    if (event.type === 'compaction/end' && event.data.error) failed.resolve(undefined)
    const record = pluginRecordOf(event)
    if (record?.type === 'plugin:olumi/compaction' && Object.hasOwn(record.data as object, 'error')) blocked.resolve(undefined)
  })
  const stop = ctx.on('session/flush', async () => {
    stop()
    writing.resolve(undefined)
    await finish.promise
    if (!commit) throw new Error('write failed')
  })
  const auto = threshold(agent, { percent: null })
  await writing.promise
  model.resume.resolve(undefined)
  await failed.promise
  const during = await threshold(agent)
  finish.resolve(undefined)
  expect(during?.percent).toBe(70)
  expect(model.order).toEqual(['ordinary', ...compact])
  if (!commit) {
    expect(await auto).toMatchObject({ percent: 70, error: 'persistence' })
    await blocked.promise
    expect(await threshold(agent)).toMatchObject({ status: 'blocked', error: 'failed', percent: 70 })
    expect(model.order).toEqual(['ordinary', ...compact])
    await threshold(agent, { percent: null })
  } else {
    expect(await auto).toMatchObject({ percent: null, error: null })
  }
  await turn
  expect(model.order).toEqual(['ordinary', ...compact, 'ordinary'])
  expect(await threshold(agent)).toMatchObject({ percent: null, status: 'idle', error: null })
})

it('G6: a failed summary checkpoint blocks even when usage is already lower', async () => {
  const { agent, model, ctx } = await fixture()
  model.usage = 70_000
  await send(agent)
  let fail = true
  ctx.on('session/flush', async () => {
    if (fail && model.order.includes('compaction/end')) {
      fail = false
      throw new Error('disk unavailable')
    }
  })
  await threshold(agent, { percent: 70 })
  await agent.whenIdle()
  const state = await threshold(agent)
  expect(state?.used).toBeLessThan(70_000)
  expect(state).toMatchObject({ status: 'blocked', error: 'failed' })
  await threshold(agent, 'retry')
  await agent.whenIdle()
  expect(await threshold(agent)).toMatchObject({ status: 'idle', error: null })
  expect(model.order).toEqual(['ordinary', ...compact])
})

it('G1: a rejected durability checkpoint retains the prior confirmed value', async () => {
  const { agent, ctx } = await fixture()
  await threshold(agent, { percent: 65 })
  let fail = true
  ctx.on('session/flush', async () => {
    if (fail) { fail = false; throw new Error('disk unavailable') }
  })
  expect(await threshold(agent, { percent: 70 })).toMatchObject({ percent: 65, error: 'persistence' })
  expect(await threshold(agent)).toMatchObject({ percent: 65, error: null })
})
