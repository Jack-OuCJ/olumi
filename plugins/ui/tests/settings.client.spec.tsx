// @vitest-environment jsdom
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_PREFERENCES, type Preferences } from '../src/preferences.ts'
import { registerSettings, registerSettingsSection } from '../src/client/settings/index.ts'
import type {} from '../src/client/settings/SettingsPage.tsx'

function fixture(initial: Partial<Preferences> = {}) {
  let values = { ...DEFAULT_PREFERENCES, ...initial, resetKey: 0 }
  const listeners = new Set<() => void>()
  function update(patch: Partial<typeof values>) {
    values = { ...values, ...patch }
    for (const listener of listeners) listener()
  }
  const store = {
    getSnapshot: () => values,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    readExplicit: () => ({ values, revision: 1 }),
    save: vi.fn(async (patch: Partial<Preferences>) => { update(patch) }),
  }
  return { store, update }
}

async function mount() {
  const runtime = await SlotTestRuntime.create()
  const { ctx } = runtime
  onTestFinished(async () => { await runtime.dispose() })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  ctx.slots.installLocale(locale)
  await runtime.root.declare({ 'settings.section': { kind: 'list', scope: 'root' } },
    ({ renderSlot }) => <>{renderSlot('settings.section', { close: vi.fn() })}</>)
  return { runtime, ctx, locale }
}

it('registers independent product and example sections, follows locale changes and disposes each entry', async () => {
  const { runtime, ctx, locale } = await mount()
  const real = fixture()
  const example = fixture({ themeEnabled: false })
  const product = ctx.plugin(scope => registerSettings(scope, real.store))
  await product.await()
  const preview = ctx.plugin(scope => registerSettingsSection(scope, {
    id: 'example', label: 'Example', order: 1001, store: example.store, dock: true, fonts: [],
  }))
  await preview.await()
  runtime.renderRoot()
  expect(ctx.slots.entries('settings.section').map(row => row.options.id)).toEqual(['olumi-ui', 'example'])
  expect(screen.getAllByRole('heading', { name: 'Interface and interaction' })).toHaveLength(2)
  expect(screen.getAllByRole('switch', { name: 'Theme enhancements' }).map(node => node.getAttribute('aria-checked')))
    .toEqual(['true', 'false'])
  expect(screen.getAllByRole('switch', { name: 'Dock badge' })).toHaveLength(1)
  await act(async () => { await preview.dispose(); locale.setLocale('zh') })
  expect(screen.getByRole('heading', { name: '界面与交互' })).toBeTruthy()
  expect(screen.queryByRole('group', { name: 'Dock 角标' })).toBeNull()
  await act(async () => { await product.dispose() })
  expect(ctx.slots.entries('settings.section')).toEqual([])
  expect(real.store.save).not.toHaveBeenCalled()
  expect(example.store.save).not.toHaveBeenCalled()
})

it('enhances only the product section and restores basic controls on pause, unload and render failure', async () => {
  const { ctx, runtime } = await mount()
  const external = createSnapshotStore(false)
  const { store, update } = fixture()
  await ctx.plugin((scope) => { registerSettings(scope, store, external) }).await()
  await ctx.plugin((scope) => {
    registerSettingsSection(scope, { id: 'example', order: 1001, store: fixture().store, fonts: [], dock: false })
  }).await()
  runtime.renderRoot()
  const fonts = () => screen.getAllByRole('button', { name: 'Body font: Default' })
  expect(fonts()).toHaveLength(2)
  const theme = screen.getAllByRole('switch', { name: 'Theme enhancements' })[0]!
  const advanced = ctx.inject(['slots'], (scope) => {
    scope.slots.inject('olumi.settings.content', () => scope.slots.register({
      name: 'olumi.settings.content', id: 'advanced',
    }, () => <button role="tab">Appearance</button>))
  })
  await act(async () => { await advanced.await(); await runtime.flush() })
  expect(ctx.slots.entries('settings.section').map(row => row.options.id)).toEqual(['olumi-ui', 'example'])
  expect(fonts()).toHaveLength(1)
  const tab = screen.getByRole('tab')
  await act(async () => { fireEvent.click(theme) })
  expect(theme.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByRole('tab')).toBe(tab)
  await act(async () => { fireEvent.click(theme) })
  act(() => { update({ presentationPaused: true }) })
  expect(fonts()).toHaveLength(2)
  act(() => { update({ presentationPaused: false }) })
  expect(fonts()).toHaveLength(1)
  act(() => { external.set(true) })
  expect(fonts()).toHaveLength(2)
  act(() => { external.set(false) })
  expect(fonts()).toHaveLength(1)
  await act(async () => { await advanced.dispose(); await runtime.flush() })
  expect(fonts()).toHaveLength(2)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => { log.mockRestore() })
  const crash = vi.fn(() => { throw new Error('settings unavailable') })
  await act(async () => {
    await ctx.inject(['slots'], (scope) => {
      scope.slots.inject('olumi.settings.content', () => scope.slots.register({ name: 'olumi.settings.content', id: 'fault' }, crash))
    }).await()
    await runtime.flush()
  })
  expect(crash).toHaveBeenCalled()
  expect(fonts()).toHaveLength(2)
  expect(store.save.mock.calls).toEqual([[{ themeEnabled: false }], [{ themeEnabled: true }]])
})

async function renderPage(initial: Partial<Preferences> = {}, fonts: readonly string[] = []) {
  const { ctx, runtime } = await mount()
  const source = fixture(initial)
  await ctx.plugin(scope => registerSettingsSection(scope, {
    id: 'test', store: source.store, fonts, dock: true, order: 5,
  })).await()
  runtime.renderRoot()
  return source
}

it('saves one setting at a time, keeps a failed candidate and ignores late results after a reset', async () => {
  const { store, update } = await renderPage()
  const theme = screen.getByRole('switch', { name: 'Theme enhancements' })
  const pending = Promise.withResolvers<void>()
  store.save.mockReturnValueOnce(pending.promise)
  fireEvent.click(theme)
  fireEvent.click(theme)
  expect(store.save.mock.calls).toEqual([[{ themeEnabled: false }]])
  expect(screen.getByRole('status').textContent).toBe('Saving…')
  await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'Home statistics' })) })
  expect(store.getSnapshot().homeStats).toBe(false)
  await act(async () => { pending.reject(new Error('offline')) })
  expect(theme.getAttribute('aria-checked')).toBe('false')
  const row = within(screen.getByRole('group', { name: 'Theme enhancements' }))
  expect(row.getByRole('alert').textContent).toContain('Could not save')
  const retry = Promise.withResolvers<void>()
  store.save.mockReturnValueOnce(retry.promise)
  fireEvent.click(row.getByRole('button', { name: 'Retry' }))
  expect(store.save.mock.calls).toEqual([[{ themeEnabled: false }], [{ homeStats: false }], [{ themeEnabled: false }]])
  act(() => { update({ resetKey: 1 }) })
  await act(async () => { retry.reject(new Error('stale')) })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('switch', { name: 'Theme enhancements' }).getAttribute('aria-checked')).toBe('true')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reset home statistics' })) })
  expect(store.save).toHaveBeenLastCalledWith({ homeStats: true })
})

it('returns focus to a picker while its save is pending and blocks duplicate actions', async () => {
  const { store } = await renderPage({ mascot: 'off' })
  const pending = Promise.withResolvers<void>()
  store.save.mockReturnValueOnce(pending.promise)
  const button = screen.getByRole('button', { name: 'Character: Off' })
  button.focus()
  fireEvent.keyDown(button, { key: 'ArrowDown' })
  const target = screen.getByRole('menuitem', { name: 'Young lady' })
  target.focus()
  await act(async () => { fireEvent.click(target) })
  expect(document.activeElement === button).toBe(true)
  fireEvent.keyDown(button, { key: 'ArrowDown' })
  fireEvent.click(button)
  expect(screen.queryByRole('menu')).toBeNull()
  expect(store.save).toHaveBeenCalledExactlyOnceWith({ mascot: 'claudegirl' })
  await act(async () => { pending.resolve() })
  expect(document.activeElement === button).toBe(true)
})

it('offers only supported characters and motion choices, with independent defaults for all fields', async () => {
  const { store } = await renderPage({ mascot: 'off', motion: 'off', dockBadge: false })
  expect(screen.getAllByRole('button', { name: /^Reset / })).toHaveLength(8)
  fireEvent.click(screen.getByRole('button', { name: 'Character: Off' }))
  expect(screen.getAllByRole('menuitem').map(node => node.textContent)).toEqual(['Off', 'Young lady', 'Warm tea girl'])
  await act(async () => { fireEvent.click(screen.getByRole('menuitem', { name: 'Young lady' })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reset character' })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reset motion' })) })
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Reset Dock badge' })) })
  expect(store.save.mock.calls).toEqual([
    [{ mascot: 'claudegirl' }], [{ mascot: 'knitgirl' }], [{ motion: 'system' }], [{ dockBadge: true }],
  ])
})

it('keeps IME and Escape local to the picker, previews only code and retries the same font after a failed save', async () => {
  const { store } = await renderPage({ codeFont: '' }, ['Maple Mono'])
  const trigger = screen.getByRole('button', { name: 'Code font: Default' })
  const sample = screen.getByText('const count = 42;')
  const body = screen.getByText('A quiet moment to read.')
  const ui = screen.getByText('New session')
  const otherFonts = [body.style.fontFamily, ui.style.fontFamily]
  trigger.focus()
  fireEvent.click(trigger)
  const picker = within(screen.getByRole('dialog')).getByRole('button', { name: 'Code font: Default' })
  expect(document.activeElement).toBe(picker)
  fireEvent.keyDown(picker, { key: 'ArrowDown' })
  const search = screen.getByRole('searchbox', { name: 'Code font' })
  fireEvent.compositionStart(search)
  fireEvent.change(search, { target: { value: 'ma' } })
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  fireEvent.compositionEnd(search)
  fireEvent.keyDown(search, { key: 'Enter' })
  fireEvent.keyUp(search, { key: 'Enter' })
  fireEvent.change(search, { target: { value: '字' } })
  expect(screen.getByRole('status').textContent).toContain('No matching fonts')
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(document.activeElement).toBe(picker)
  fireEvent.keyDown(picker, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(trigger)

  fireEvent.click(trigger)
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.click(dialog.getByRole('button', { name: 'Code font: Default' }))
  const input = screen.getByRole('searchbox')
  fireEvent.change(input, { target: { value: 'maple' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(dialog.getByText('const count = 42;').style.fontFamily).toContain('Maple Mono')
  expect(sample.style.fontFamily).not.toContain('Maple Mono')
  expect(store.save).not.toHaveBeenCalled()
  store.save.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Save' })) })
  expect(document.activeElement).toBe(trigger)
  const row = within(screen.getByRole('group', { name: 'Code font' }))
  expect(row.getByRole('alert').textContent).toContain('Could not save')
  expect(row.getByRole('button', { name: 'Code font: Maple Mono' })).toBe(trigger)
  expect(sample.style.fontFamily).toContain('Maple Mono')
  expect(store.getSnapshot().codeFont).toBe('')
  await act(async () => { fireEvent.click(row.getByRole('button', { name: 'Retry' })) })
  expect(row.queryByRole('alert')).toBeNull()
  expect(store.save.mock.calls).toEqual([[{ codeFont: 'Maple Mono' }], [{ codeFont: 'Maple Mono' }]])
  expect(store.getSnapshot().codeFont).toBe('Maple Mono')
  expect([body.style.fontFamily, ui.style.fontFamily]).toEqual(otherFonts)
})

it('accepts a manual family without discovery, rejects paths and falls back without erasing a missing choice', async () => {
  const { store } = await renderPage()
  const row = within(screen.getByRole('group', { name: 'Code font' }))
  const sample = row.getByText('const count = 42;')
  expect(sample.style.fontFamily).toContain('--dsh-font-family-code-default')
  expect(sample.style.fontFamily).not.toContain('Maple Mono')
  fireEvent.click(row.getByRole('button', { name: 'Code font: Maple Mono' }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.click(dialog.getByText('Enter a font name manually'))
  function type(name: string) {
    fireEvent.click(dialog.getByRole('button', { name: /^Code font:/ }))
    const input = screen.getByRole('searchbox')
    fireEvent.change(input, { target: { value: name } })
    fireEvent.keyDown(input, { key: 'Enter' })
  }
  type('/path/to/font')
  expect(dialog.getByRole('alert').textContent).toContain('family name')
  const save = dialog.getByRole('button', { name: 'Save' })
  fireEvent.click(save)
  expect(store.save).not.toHaveBeenCalled()
  type('  手写字体  ')
  await act(async () => { fireEvent.click(save) })
  expect(store.save.mock.calls).toEqual([[{ codeFont: '手写字体' }]])
  expect(row.getByRole('button', { name: 'Code font: 手写字体' })).toBeTruthy()
  expect(sample.style.fontFamily).not.toContain('手写字体')
  await act(async () => { fireEvent.click(row.getByRole('button', { name: 'Reset code font' })) })
  expect(store.save).toHaveBeenLastCalledWith({ codeFont: 'Maple Mono' })
})

it('requests local fonts only on demand, recovers from denial and lists a family just once', async () => {
  const query = vi.fn().mockRejectedValueOnce(new Error('denied'))
    .mockResolvedValue([{ family: 'Local Sans' }, { family: 'Local Sans' }])
  vi.stubGlobal('queryLocalFonts', query)
  onTestFinished(() => { vi.unstubAllGlobals() })
  const { ctx, runtime } = await mount()
  const { store } = fixture()
  await ctx.plugin(scope => registerSettings(scope, store)).await()
  runtime.renderRoot()
  fireEvent.click(screen.getByRole('button', { name: 'Body font: Default' }))
  expect(query).not.toHaveBeenCalled()
  const dialog = within(screen.getByRole('dialog'))
  const load = dialog.getByText('Load local fonts')
  await act(async () => { fireEvent.click(load) })
  expect(dialog.getByRole('alert').textContent).toContain('manually')
  await act(async () => { fireEvent.click(load) })
  expect(dialog.queryByRole('alert')).toBeNull()
  fireEvent.click(dialog.getByRole('button', { name: 'Body font: Default' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Local Sans' }))
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Save' })) })
  expect(query).toHaveBeenCalledTimes(2)
  expect(store.save.mock.calls).toEqual([[{ bodyFont: 'Local Sans' }]])
})

it('does not replace a newer candidate with a delayed echo of an accepted write', async () => {
  const { store, update } = await renderPage()
  store.save.mockResolvedValueOnce(undefined)
  const theme = screen.getByRole('switch', { name: 'Theme enhancements' })
  await act(async () => { fireEvent.click(theme) })
  const pending = Promise.withResolvers<void>()
  store.save.mockReturnValueOnce(pending.promise)
  fireEvent.click(theme)
  expect(store.save.mock.calls).toEqual([[{ themeEnabled: false }], [{ themeEnabled: true }]])
  act(() => { update({ themeEnabled: false }) })
  expect(theme.getAttribute('aria-checked')).toBe('true')
  await act(async () => { pending.reject(new Error('offline')) })
  expect(theme.getAttribute('aria-checked')).toBe('true')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Retry' })) })
  expect(store.getSnapshot().themeEnabled).toBe(true)
})

it('offers the supplied fonts without requiring local font permissions and restores the host default', async () => {
  const { store } = await renderPage({ uiFont: 'Menlo' }, ['Menlo', 'Monaco'])
  fireEvent.click(screen.getByRole('button', { name: 'Interface font: Menlo' }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.click(dialog.getByRole('button', { name: 'Interface font: Menlo' }))
  expect(screen.getAllByRole('menuitem').map(node => node.textContent)).toContain('Monaco')
  fireEvent.click(screen.getByRole('menuitem', { name: 'Default' }))
  await act(async () => { fireEvent.click(dialog.getByRole('button', { name: 'Save' })) })
  expect(store.save.mock.calls).toEqual([[{ uiFont: '' }]])
})
