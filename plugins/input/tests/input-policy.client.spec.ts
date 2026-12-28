/** Live policy replacement against the real trigger service and retained Session scopes. */
import { Context } from '@deepseek-ai/cordis'
import { InputTriggerService } from '@deepseek-ai/dsh-client-input-trigger/client'
import { TestSessions } from '@deepseek-ai/dsh-client-test-runtime'
import { expect, it, onTestFinished } from 'vitest'
import * as input from '../src/client/index.ts'

async function bench() {
  const ctx = new Context()
  const sessions = new TestSessions(async (action) => { await action() }, ctx)
  onTestFinished(async () => {
    await sessions.disposeScopes()
    await ctx.fiber.dispose()
  })
  ctx.provide('sessions', sessions)
  await ctx.plugin(InputTriggerService).await()
  const triggers = ctx.inputTriggers
  ctx.effect(() => triggers.registerSource({
    trigger: '/', name: 'command', candidates: async () => [{ name: 'open' }],
    onPick: () => 'handled', matchEnter: async () => 'handled', matchSpace: () => 'handled',
  }))
  const session = async (id: string) => {
    const reference = sessions.retainFor(ctx, await sessions.add({ id }))
    await reference.ready
    const scope = reference.binding.ctx
    scope.on('slash/input-insert-text', () => true)
    return triggers.sessionOf(scope)
  }
  return { ctx, triggers, session }
}

it('reorders a live search on mount, unload and remount without accepting a superseded response', async () => {
  const { ctx, triggers, session } = await bench()
  const pending = Promise.withResolvers<readonly { name: string }[]>()
  const requests: AbortSignal[] = []
  ctx.effect(() => triggers.registerSource({
    trigger: '/', name: 'skill', order: 2,
    candidates: (_, { signal }) => {
      requests.push(signal)
      if (requests.length === 2) return pending.promise
      return Promise.resolve([{ name: 'open' }])
    },
    onPick: () => ({ text: '/open ' }),
  }))
  const controller = await session('one')
  const menu = () => controller.menu.getSnapshot()
  controller.track('/op', 3, { tier: 'plain' }, 1)
  await Promise.resolve()
  expect(menu().highlight?.source).toBe('command')
  const first = ctx.plugin(input)
  await first.await()
  expect(menu().groups.map(group => group.source)).toEqual(['skill', 'command'])
  expect(controller.arbitrate('enter', false)).toBe('consumed')
  await first.dispose()
  expect(requests[1]?.aborted).toBe(true)
  pending.resolve([{ name: 'stale' }])
  await Promise.resolve()
  expect(menu().groups.map(group => group.source)).toEqual(['command', 'skill'])
  expect(menu().groups[1]?.items).toEqual([{ name: 'open' }])
  expect(menu().highlight?.source).toBe('command')
  await ctx.plugin(input).await()
  expect(menu().highlight?.source).toBe('skill')
  controller.track('/', 1, { tier: 'plain' }, 2)
  await Promise.resolve()
  expect(menu().highlight?.source).toBe('command')
})

it('scopes a successful leading pick to one draft and releases it on policy disposal', async () => {
  const { ctx, triggers, session } = await bench()
  ctx.effect(() => triggers.registerSource({
    trigger: '/', name: 'skill', order: 2, candidates: async () => [{ name: 'open' }],
    onPick: () => ({ text: '/open ' }),
  }))
  const fiber = ctx.plugin(input)
  await fiber.await()
  const one = await session('one')
  const two = await session('two')
  one.track('/op', 3, { tier: 'plain' }, 1)
  await Promise.resolve()
  one.pick('skill', 0)
  const line = '/open test'
  const signal = new AbortController().signal
  for (const controller of [one, two]) controller.track(line, 5, { tier: 'plain' }, 2)
  expect(one.onSpace()).toBe(false)
  expect(two.onSpace()).toBe(true)
  expect(await one.adjudicate(line, signal, { attachments: 0 })).toBeUndefined()
  expect(await two.adjudicate(line, signal, { attachments: 0 })).toBe('handled')
  await expect(one.adjudicate(line, AbortSignal.abort(), { attachments: 0 })).rejects.toMatchObject({ name: 'AbortError' })
  await fiber.dispose()
  expect(one.onSpace()).toBe(true)
  expect(await one.adjudicate(line, signal, { attachments: 0 })).toBe('handled')
  await ctx.plugin(input).await()
  expect(await one.adjudicate(line, signal, { attachments: 0 })).toBe('handled')
})
