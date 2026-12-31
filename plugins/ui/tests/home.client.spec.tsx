// @vitest-environment jsdom
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { fireEvent, screen } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_PREFERENCES, type Preferences } from '../src/preferences.ts'
import { registerHome } from '../src/client/home/index.ts'

async function setup() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('en')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  await runtime.declare({ 'conversation.hero.footer': { kind: 'list', scope: 'root' } })
  const store = {
    getSnapshot: () => DEFAULT_PREFERENCES,
    subscribe: () => () => {},
    save: vi.fn(async (_patch: Partial<Preferences>) => {}),
  }
  const feature = await runtime.mount(ctx => registerHome(ctx, store))
  runtime.renderSlot('conversation.hero.footer', {})
  return { runtime, feature, store }
}

it('leaves a blank home empty and shows only reported token buckets for listed sessions', async () => {
  const { runtime, feature } = await setup()
  const tokenUsage = { uncachedInputTokens: 30, outputTokens: 7, cacheReadTokens: 8, cacheWriteTokens: 10 }
  await runtime.sessions.add({ id: 'draft', summary: { blank: true, projectionValues: { tokenUsage } } })
  expect(screen.queryByRole('region')).toBeNull()
  const footer = document.querySelector('[data-slot="conversation.hero.footer"]')!
  expect(footer.textContent).toBe('')
  // The DSH list slot and entry keep layout-neutral anchors even when the component returns null.
  for (const element of [footer, ...footer.querySelectorAll('*')]) expect(getComputedStyle(element).display).toBe('contents')
  expect(document.activeElement).toBe(document.body)
  await runtime.sessions.add({ id: 'unreported' })
  expect(screen.queryByText(/tokens/i)).toBeNull()
  await runtime.sessions.add({ id: 'measured', summary: { projectionValues: { tokenUsage } } })
  expect(screen.getByRole('region', { name: 'Session usage' }).textContent).toContain('55 tokens · 1 of 2 sessions')
  await feature.dispose()
  expect(screen.queryByRole('region')).toBeNull()
})

it('groups the last update of each session by local date, not by token settlement', async () => {
  const { runtime } = await setup()
  const today = new Date(2026, 0, 3, 12)
  vi.spyOn(Date, 'now').mockReturnValue(today.getTime())
  onTestFinished(() => { vi.restoreAllMocks() })
  await runtime.sessions.add({ id: 'old', summary: { updatedAt: new Date(2025, 11, 6, 23).getTime() } })
  await runtime.sessions.add({ id: 'start', summary: { updatedAt: new Date(2025, 11, 7).getTime() } })
  await runtime.sessions.add({ id: 'first', summary: { updatedAt: new Date(2026, 0, 3).getTime() } })
  await runtime.sessions.add({ id: 'second', summary: { updatedAt: today.getTime() } })
  expect(screen.getByRole('img', { name: /2025-12-07: 1.*2026-01-03: 2/ }).getAttribute('aria-label')).not.toContain('2025-12-06')
  expect(screen.getByText('Last updated in the past 28 days: 3')).toBeTruthy()
})

it('keeps a rejected layout choice available for retry and submits it just once per attempt', async () => {
  const { runtime, store } = await setup()
  await runtime.sessions.add({ id: 'reported', summary: { updatedAt: Date.now() } })
  store.save.mockRejectedValueOnce(new Error('not writable'))
  const toggle = screen.getByRole('button', { name: 'Switch to classic' })
  fireEvent.click(toggle)
  fireEvent.click(toggle)
  const retry = await screen.findByRole('button', { name: 'Retry' })
  expect(store.save.mock.calls).toEqual([[{ homeLayout: 'classic' }]])
  fireEvent.click(retry)
  await runtime.flush()
  expect(screen.queryByText('Could not save layout')).toBeNull()
  expect(screen.getByRole('button', { name: 'Switch to workbench' })).toBeTruthy()
  expect(store.save.mock.calls).toEqual([[{ homeLayout: 'classic' }], [{ homeLayout: 'classic' }]])
})

it('restores the default layout from classic without resetting any other preferences', async () => {
  const { runtime, store } = await setup()
  await runtime.sessions.add({ id: 'existing', summary: { updatedAt: Date.now() } })
  fireEvent.click(screen.getByRole('button', { name: 'Switch to classic' }))
  await runtime.flush()
  fireEvent.click(screen.getByTitle('Restore default layout'))
  await runtime.flush()
  expect(store.save).toHaveBeenLastCalledWith({ homeLayout: 'workbench' })
  expect(screen.getByRole('button', { name: 'Switch to classic' })).toBeTruthy()
})
