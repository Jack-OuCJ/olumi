// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { SyncedConfigEntry } from '@deepseek-ai/dsh-client-modules/src/client/synced-config.ts'
import { expect, it, onTestFinished, vi } from 'vitest'
import type { PreferenceConfig } from '../src/client/settings/preferences.ts'
import * as ui from '@deepseek-ai/dsh-client-olumi-ui/client'

it('removes only its theme when disabled or a competing plugin starts, without replacing the form', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const config = new SyncedConfigEntry({ themeEnabled: true })
  const listeners = new Set<() => void>()
  const plugins: { id: string }[] = []
  const snapshot = { syncing: false, failures: [] as { id: string; message: string }[] }
  const state = {
    getSnapshot: () => snapshot,
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
  }
  const name: string = 'modules'
  ctx.provide(name, { manifest: { plugins }, entries: { state } })
  const input = document.createElement('input')
  document.body.append(input)
  onTestFinished(() => input.remove())
  input.value = 'draft'
  const fiber = ctx.plugin(ui, config.activate() as PreferenceConfig)
  await fiber.await()
  const enabled = () => document.body.hasAttribute('data-olumi-theme')
  await vi.waitFor(() => expect(enabled()).toBe(true))
  const font = (role: string) => document.body.style.getPropertyValue(`--olumi-${role}-font`)
  expect(font('code')).toBe('"Maple Mono"')
  config.update({ codeFont: 'Missing Mono', motion: 'off' })
  expect(font('code')).toBe('"Missing Mono"')
  expect(font('body')).toBe('')
  expect(font('ui')).toBe('')
  expect(document.body.hasAttribute('data-olumi-still')).toBe(true)
  config.update({ themeEnabled: false })
  await vi.waitFor(() => expect(enabled()).toBe(false))
  expect(font('code')).toBe('')
  expect(document.body.hasAttribute('data-olumi-still')).toBe(false)
  plugins.push({ id: 'dsh-claude-style' })
  for (const listener of listeners) listener()
  config.update({ themeEnabled: true })
  await Promise.resolve()
  expect(enabled()).toBe(false)
  snapshot.failures = [{ id: 'dsh-claude-style', message: 'load failed' }]
  for (const listener of listeners) listener()
  await vi.waitFor(() => expect(enabled()).toBe(true))
  snapshot.syncing = true
  snapshot.failures = []
  for (const listener of listeners) listener()
  await vi.waitFor(() => expect(enabled()).toBe(false))
  snapshot.syncing = false
  for (const listener of listeners) listener()
  await Promise.resolve()
  expect(enabled()).toBe(false)
  plugins.pop()
  for (const listener of listeners) listener()
  await vi.waitFor(() => expect(enabled()).toBe(true))
  config.update({ themeEnabled: true, presentationPaused: true })
  await vi.waitFor(() => expect(enabled()).toBe(false))
  expect(document.body.hasAttribute('data-olumi-active')).toBe(false)
  config.update({ themeEnabled: true, presentationPaused: false })
  await vi.waitFor(() => expect(enabled()).toBe(true))
  expect(document.body.querySelector('input')?.value).toBe('draft')
  await fiber.dispose()
  expect(enabled()).toBe(false)
  expect(listeners.size).toBe(0)
})

it('checks the live loader after a boot failure and a failed replacement that kept the old fiber', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const id = 'dsh-claude-style'
  const listeners = new Set<() => void>()
  const state = {
    getSnapshot: () => ({ syncing: false, failures: [{ id, message: 'failed' }] }),
    subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn) } },
  }
  const loaderKey: string = 'loader'
  const modulesKey: string = 'modules'
  const row = { options: { name: id }, fiber: { state: 3 } }
  ctx.provide(loaderKey, { entries: () => [row], await: async () => {} })
  ctx.provide(modulesKey, { manifest: { plugins: [{ id }] }, entries: { state } })
  const config = new SyncedConfigEntry({ themeEnabled: true })
  await ctx.plugin(ui, config.activate() as PreferenceConfig).await()
  const enabled = () => document.body.hasAttribute('data-olumi-theme')
  await vi.waitFor(() => expect(enabled()).toBe(true))
  row.fiber.state = 2
  for (const listener of listeners) listener()
  await vi.waitFor(() => expect(enabled()).toBe(false))
})

it('honors the motion setting without theme colors and follows system changes', async () => {
  const ctx = new Context()
  const media = Object.assign(new EventTarget(), { matches: true })
  vi.stubGlobal('matchMedia', () => media)
  onTestFinished(async () => { await ctx.fiber.dispose(); vi.unstubAllGlobals() })
  const key: string = 'modules'
  ctx.provide(key, { manifest: { plugins: [] }, entries: { state: {
    subscribe: () => () => {}, getSnapshot: () => ({ syncing: false, failures: [] }),
  } } })
  const config = new SyncedConfigEntry({ themeEnabled: false, motion: 'system' })
  const fiber = ctx.plugin(ui, config.activate() as PreferenceConfig)
  await fiber.await()
  const still = () => document.body.hasAttribute('data-olumi-still')
  expect(still()).toBe(true)
  media.matches = false
  media.dispatchEvent(new Event('change'))
  expect(still()).toBe(false)
  config.update({ themeEnabled: false, motion: 'off' })
  expect(still()).toBe(true)
  await fiber.dispose()
  expect(still()).toBe(false)
})
