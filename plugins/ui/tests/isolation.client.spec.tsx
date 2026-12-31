// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { screen } from '@testing-library/react'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import * as ui from '@deepseek-ai/dsh-client-olumi-ui/client'

const modules = vi.hoisted(() => ({ registerHome: vi.fn(), registerMascot: vi.fn() }))
vi.mock('../src/client/home/index.ts', () => ({ registerHome: modules.registerHome }))
vi.mock('../src/client/mascot/native-character.ts', () => ({ registerMascot: modules.registerMascot }))

it.each(['home', 'mascot', 'theme'])('keeps the settings page and other scopes when %s activation fails', async failed => {
  const runtime = await SlotTestRuntime.create()
  const { ctx } = runtime
  onTestFinished(async () => { await runtime.dispose(); vi.restoreAllMocks() })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  ctx.slots.installLocale(locale)
  const key: string = 'modules'
  ctx.provide(key, { manifest: { plugins: [] }, entries: { state: {
    subscribe: () => () => {}, getSnapshot: () => ({ syncing: false }),
  } } })
  await runtime.root.declare({ 'settings.section': { kind: 'list', scope: 'root' } },
    ({ renderSlot }) => <>{renderSlot('settings.section', { close: vi.fn() })}</>)
  const fail = vi.fn(() => { throw new Error(`unavailable: ${failed}`) })
  modules.registerHome.mockReset()
  modules.registerMascot.mockReset()
  if (failed === 'home') modules.registerHome.mockImplementationOnce(fail)
  if (failed === 'mascot') modules.registerMascot.mockImplementationOnce(fail)
  if (failed === 'theme') {
    const set = document.body.setAttribute.bind(document.body)
    vi.spyOn(document.body, 'setAttribute').mockImplementation((name, value) => {
      if (name === 'data-olumi-theme') fail()
      set(name, value)
    })
  }
  const fiber = ctx.plugin(ui, syncedConfig({}))
  await fiber.await()
  await vi.waitFor(() => {
    expect(fail).toHaveBeenCalledOnce()
    expect(modules.registerHome).toHaveBeenCalledOnce()
    expect(modules.registerMascot).toHaveBeenCalledOnce()
  })
  await runtime.flush()
  runtime.renderRoot()
  expect(screen.getByRole('switch', { name: 'Theme enhancements' }).getAttribute('aria-checked')).toBe('true')
  expect(document.body.hasAttribute('data-olumi-theme')).toBe(failed !== 'theme')
  expect(document.body.hasAttribute('data-olumi-active')).toBe(true)
  expect(ui.Button).toBeDefined()
})
