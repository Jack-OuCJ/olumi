/** Replay the Web Host's first request and subsequent model switches with a keyless adapter. */
import { fileURLToPath } from 'node:url'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionRequestId } from '@deepseek-ai/dsh-api-session-controller/types'
import { expect, it } from 'vitest'
import { launchWebScaffold, webSnapshotMode } from './scaffold.ts'

it.skipIf(webSnapshotMode() === 'record')('restores each model’s speed in the Web Session log', async () => {
  const fixture = fileURLToPath(new URL('../../../snapshots/web/model-speed/session.v4.jsonl', import.meta.url))
  const provider = 'openai-codex'
  const first = { provider, model: 'gpt-6.3-astra' }
  const second = { provider, model: 'gpt-6.2-sol' }
  const scaffold = await launchWebScaffold({
    replayFixture: fixture,
    compareReplaySession: true,
    replayProviders: [{ id: provider, name: 'OpenAI Codex', models: [
      { id: first.model, name: first.model, speeds: ['standard', 'fast'] },
      { id: second.model, name: second.model, speeds: ['standard', 'fast', 'ultrafast'] },
    ] }],
  })
  try {
    const { agentDefaultModel, sessionController, agents } = scaffold.ctx
    await agentDefaultModel.saveSelection(first)
    await agentDefaultModel.saveSpeed(first, 'fast')
    const { sessionId } = await sessionController.create({ cwd: scaffold.workspaceCwd })
    const agent = agents.get(sessionId)!
    expect(agent.model.current()).toEqual({ ...first, speed: 'fast' })
    const settled = scaffold.whenTurnSettled()
    await sessionController.prompt({
      sessionId, requestId: brandString<SessionRequestId>('speed-check'), mode: 'queue',
      content: [{ type: 'text', text: 'Reply with OK.' }],
    }, new AbortController().signal)
    expect(await settled).toBe(sessionId)
    const events = agent.session.snapshotEvents()
    expect(events.find(event => event.type === 'turn/end')?.data.reason.kind).toBe('completed')
    expect(events.find(event => event.type === 'request/header')?.data.header.config.speed).toBe('fast')
    expect(agent.model.current()?.speed).toBe('fast')
    await sessionController.selectModel({ sessionId, ...second })
    expect(agent.model.current()).toEqual({ ...second, speed: 'standard' })
    await sessionController.selectModel({ sessionId, ...second, speed: 'ultrafast' })
    const sol = await sessionController.create({ cwd: scaffold.workspaceCwd })
    expect(agents.get(sol.sessionId)?.model.current()).toEqual({ ...second, speed: 'ultrafast' })
    await sessionController.selectModel({ sessionId, ...first })
    expect(agent.model.current()).toEqual({ ...first, speed: 'fast' })
    await sessionController.selectModel({ sessionId, ...second })
    expect(agent.model.current()).toEqual({ ...second, speed: 'ultrafast' })
    await sessionController.selectModel({ sessionId, ...second, speed: 'standard' })
    expect(agentDefaultModel.speedFor(second)).toBeUndefined()
    expect(agents.get(sol.sessionId)?.model.current()).toEqual({ ...second, speed: 'ultrafast' })
    await sessionController.selectModel({ sessionId, ...first })
    expect(agent.model.current()).toEqual({ ...first, speed: 'fast' })
    expect(agentDefaultModel.speedFor(first)).toBe('fast')

    // Resume a stored selection from a version that allowed Ultrafast on Astra.
    const legacy = await agents.create({ meta: { cwd: scaffold.workspaceCwd }, agentOptions: agent.options })
    const legacyId = legacy.agent.id
    try {
      legacy.agent.model.select({ ...first, speed: 'ultrafast' })
    } finally {
      await legacy.dispose()
    }
    await sessionController.resolveAgent(legacyId)
    const restored = agents.get(legacyId)!.model.current()!
    expect(restored).toEqual({ ...first, speed: 'ultrafast' })
    expect((await scaffold.ctx.llm.resolveCallConfig(restored)).speed).toBe('standard')
    await expect(sessionController.selectModel({ sessionId: legacyId, ...first, speed: 'ultrafast' }))
      .rejects.toMatchObject({ code: 'model-selection/unsupported-speed' })
    expect(agentDefaultModel.speedFor(first)).toBe('fast')
    await sessionController.selectModel({ sessionId: legacyId, ...first, speed: 'fast' })
    expect(agents.get(legacyId)?.model.current()).toEqual({ ...first, speed: 'fast' })
  } finally {
    await scaffold.close()
  }
})
