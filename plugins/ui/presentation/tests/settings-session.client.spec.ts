// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { adoptSettingsForm, clearPrefsAttributes, disposePrefsBinding, loadPrefs, readPrefs } from '../packages/client/src/core/prefs.ts'
import { ClaudeStyleSettingsSection } from '../packages/client/src/features/settings/settings.ts'
import { setFeatureRegistry } from '../packages/client/src/core/feature.ts'
import model from '../packages/client/src/features/model/model-picker.manifest.ts'
import modelCopy from '../packages/client/src/features/model/model.copy.json'

vi.mock('virtual:dsh-claude-style/settings-controls', () => ({ ROW_CONTROLS: {} }))
vi.mock('virtual:dsh-claude-style/generated', () => ({ PALETTE_CARDS: [] }))
vi.mock('../packages/client/src/shared/visual-owner.ts', () => ({ pageOwner: () => 'skin' }))
vi.mock('../packages/client/src/shared/motion.ts', () => ({ motionMs: () => 0 }))
vi.mock('../packages/client/src/shared/segment-group.ts', () => ({ ClaudeStyleSegmentGroup: 'div', useSlidingPill() {} }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({ Tag: 'span' }))

const mutate = vi.fn<(ops: { path: string[], value: unknown }[]) => Promise<boolean>>()
const navigation = { rows: [], select: vi.fn(), unavailable: vi.fn(), clear: vi.fn() }
function page(query = '', category = 'general') {
  return createElement(ClaudeStyleSettingsSection, { navigation: { ...navigation, category, query } })
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Object.defineProperty(document, 'fonts', { value: { status: 'loaded' }, configurable: true })
  const value: Record<string, unknown> = { motion: 'off', composerFontSize: '16', username: 'Alex', uiFont: 'Inter' }
  mutate.mockReset().mockImplementation(async ops => {
    for (const op of ops) value[op.path[0]] = op.value
    return true
  })
  const form = { getSnapshot: () => ({ status: 'ready', value }), mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
})

afterEach(() => {
  cleanup()
  setFeatureRegistry([])
  vi.useRealTimers()
  clearPrefsAttributes()
  disposePrefsBinding()
  vi.unstubAllGlobals()
})

it('reloads task card choices and retries a reset without changing other settings', async () => {
  const chat = () => render(page('', 'conversation'))
  let view = chat()
  const button = (name: string) => view.getByRole('button', { name })
  const toggle = () => view.getByRole('switch', { name: 'Auto-collapse when complete' })
  const click = async (node: HTMLElement) => act(async () => { node.click() })
  expect(button('Summary').getAttribute('aria-pressed')).toBe('true')
  expect(view.getByText('13 px')).toBeTruthy()
  expect(toggle().getAttribute('aria-checked')).toBe('true')
  await click(button('Expanded'))
  expect(readPrefs().taskCardMode).toBe('expanded')
  await click(button('Decrease task font size'))
  expect(button('Decrease task font size').matches(':disabled')).toBe(true)
  for (let i = 0; i < 6; i++) await click(button('Increase task font size'))
  expect(button('Increase task font size').matches(':disabled')).toBe(true)
  await click(toggle())
  await click(button('Hidden'))
  view.unmount()
  loadPrefs()
  view = chat()
  expect(view.getByText('18 px')).toBeTruthy()
  expect(button('Decrease task font size').matches(':disabled')).toBe(true)
  expect(toggle().matches(':disabled')).toBe(true)
  expect(toggle().getAttribute('aria-checked')).toBe('false')
  expect(view.getByText(/tasks still run/i)).toBeTruthy()
  mutate.mockResolvedValueOnce(false)
  await click(button('Reset task card defaults'))
  expect(readPrefs()).toMatchObject({ taskCardMode: 'hidden', taskCardFontSize: '18', taskCardAutoCollapse: false })
  await click(within(view.getByRole('alert')).getByRole('button'))
  expect(view.queryByRole('alert')).toBeNull()
  expect(readPrefs()).toMatchObject({ taskCardMode: 'summary', taskCardFontSize: '13', taskCardAutoCollapse: true, composerFontSize: '16', username: 'Alex' })
  expect(mutate.mock.calls.at(-1)![0].map(op => op.path[0]).sort()).toEqual(['taskCardAutoCollapse', 'taskCardFontSize', 'taskCardMode'])
})

it.each([true, false])('keeps a rejected size across filtering (response before filtering: %s)', async early => {
  const failure = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(failure.promise)
  const view = render(page())
  const slider = () => view.container.querySelector<HTMLInputElement>('[data-dsh-claude-settings-row="composerFontSize"] input')!
  fireEvent.change(slider(), { target: { value: '19' } })
  const reject = () => act(async () => { failure.resolve(false) })
  if (early) await reject()
  view.rerender(page('unrelated query'))
  expect(slider()).toBeNull()
  if (!early) await reject()
  view.rerender(page())
  expect(readPrefs().composerFontSize).toBe('16')
  expect(slider().value).toBe('19')
  await act(async () => { within(view.getByRole('alert')).getByRole('button').click() })
  expect(readPrefs().composerFontSize).toBe('19')
  expect(view.queryByRole('alert')).toBeNull()
})

it.each([true, false])('cancels a slow username autosave without reviving the abandoned edit (unmount: %s)', async leave => {
  vi.useFakeTimers()
  const accepted = Promise.withResolvers<void>()
  const save = mutate.getMockImplementation()!
  // The Host serializes all admitted writes behind the first one.
  mutate.mockImplementation(async ops => { await accepted.promise; return save(ops) })
  const view = render(page())
  const input = view.getByRole('textbox', { name: 'Username' }) as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'Ada' } })
  act(() => { vi.advanceTimersByTime(600) })
  expect(mutate).toHaveBeenCalledOnce()
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(input.value).toBe('Alex')
  if (leave) view.unmount()
  const sent = mutate.mock.calls.length
  await act(async () => { accepted.resolve() })
  expect(readPrefs().username).toBe('Alex')
  if (leave) expect(mutate).toHaveBeenCalledTimes(sent)
  else expect(input.value).toBe('Alex')
})

it('retires a rejected card reset when the picker saves a newer font', async () => {
  mutate.mockResolvedValueOnce(false)
  const view = render(page('Interface', 'appearance'))
  const card = () => view.container.querySelector<HTMLElement>('.dsh-claude-typeface-card[data-role="ui"]')!
  await act(async () => { card().querySelector<HTMLButtonElement>('[data-action=reset]')!.click() })
  expect(view.getByRole('alert')).toBeTruthy()
  await act(async () => { card().click() })
  const query = document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  fireEvent.input(query, { target: { value: 'New Family' } })
  await act(async () => { fireEvent.keyDown(query, { key: 'Enter' }) })
  expect(readPrefs().fontUi).toContain('New Family')
  expect(view.queryByRole('alert')).toBeNull()
  expect(card().textContent).toContain(readPrefs().fontUi[0])
})

it('offers a failed parent switch again without reopening its hidden child', async () => {
  setFeatureRegistry([{ ...model, copy: modelCopy, chunk: model.id }])
  mutate.mockResolvedValueOnce(false)
  const view = render(page('Quick providers'))
  const parent = view.getByRole('switch')
  expect(parent.getAttribute('aria-checked')).toBe('true')
  await act(async () => { parent.click() })
  expect(view.queryByText('Quick providers')).toBeNull()
  expect(view.getByRole('switch').getAttribute('aria-checked')).toBe('false')
  await act(async () => { within(view.getByRole('alert')).getByRole('button').click() })
  expect(readPrefs().modelPicker).toBe(false)
  expect(view.queryByRole('alert')).toBeNull()
  expect(view.queryByRole('switch')).toBeNull()
})

it('does not revive an old reset when a font picker write is already pending at rejection', async () => {
  const reset = Promise.withResolvers<boolean>()
  const pick = Promise.withResolvers<void>()
  const save = mutate.getMockImplementation()!
  mutate.mockReturnValueOnce(reset.promise).mockImplementationOnce(async ops => { await pick.promise; return save(ops) })
  const view = render(page('Interface', 'appearance'))
  const card = () => view.container.querySelector<HTMLElement>('.dsh-claude-typeface-card[data-role="ui"]')!
  fireEvent.click(card().querySelector<HTMLButtonElement>('[data-action=reset]')!)
  await act(async () => { card().click() })
  const query = document.querySelector<HTMLInputElement>('[role="dialog"] input')!
  fireEvent.input(query, { target: { value: 'Custom Family' } })
  fireEvent.keyDown(query, { key: 'Enter' })
  expect(mutate).toHaveBeenCalledTimes(2)
  await act(async () => { reset.resolve(false) })
  await act(async () => { pick.resolve() })
  expect(readPrefs().fontUi).toContain('Custom Family')
  expect(view.queryByRole('alert')).toBeNull()
  expect(card().textContent).toContain(readPrefs().fontUi[0])
})

it.each(['accepted', 'rejected'])('cancels a second username edit after an %s save', async status => {
  vi.useFakeTimers()
  const view = render(page())
  const input = view.getByRole('textbox', { name: 'Username' }) as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'Ada' } })
  if (status === 'accepted') {
    await act(async () => { vi.advanceTimersByTime(600) })
    expect(readPrefs().username).toBe('Ada')
  } else {
    mutate.mockResolvedValueOnce(false)
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(view.getByRole('alert')).toBeTruthy()
    input.focus()
  }
  fireEvent.change(input, { target: { value: 'Adam' } })
  await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
  expect(input.value).toBe('Alex')
  expect(readPrefs().username).toBe('Alex')
  expect(view.queryByRole('alert')).toBeNull()
})

it('holds an accepted size while a later field delays mirror publication', async () => {
  let snapshot = { status: 'ready', revision: 12, value: { composerFontSize: '16', sidebarFontSize: '13' } }
  const first = Promise.withResolvers<boolean>()
  const second = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
  const form = { getSnapshot: () => snapshot, mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const view = render(page())
  const slider = (key: string) => view.container.querySelector<HTMLInputElement>(`[data-dsh-claude-settings-row="${key}"] input`)!
  fireEvent.change(slider('composerFontSize'), { target: { value: '19' } })
  fireEvent.change(slider('sidebarFontSize'), { target: { value: '15' } })
  expect(mutate).toHaveBeenCalledTimes(2)
  // The controller only publishes the last accepted view in a burst.
  await act(async () => { first.resolve(true) })
  expect(slider('composerFontSize').value).toBe('19')
  expect(slider('sidebarFontSize').value).toBe('15')
  snapshot = { ...snapshot, revision: 14, value: { composerFontSize: '19', sidebarFontSize: '15' } }
  await act(async () => { second.resolve(true) })
  expect(readPrefs()).toMatchObject(snapshot.value)
})

it('does not replay a rejected size against an external edit published during recovery', async () => {
  let snapshot = { status: 'ready', revision: 12, value: { composerFontSize: '16' } }
  mutate.mockImplementationOnce(async () => {
    snapshot = { ...snapshot, revision: 13, value: { composerFontSize: '18' } }
    return false
  })
  const form = { getSnapshot: () => snapshot, mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const view = render(page())
  const slider = view.container.querySelector<HTMLInputElement>('[data-dsh-claude-settings-row="composerFontSize"] input')!
  await act(async () => { fireEvent.change(slider, { target: { value: '19' } }) })
  expect(readPrefs().composerFontSize).toBe('18')
  const alert = view.getByRole('alert')
  const retry = within(alert).queryByRole('button')
  if (retry) await act(async () => { retry.click() })
  expect(mutate).toHaveBeenCalledOnce()
  expect(view.getByRole('alert').textContent).toMatch(/changed/i)
  expect(view.queryByRole('alert')?.querySelector('button')).toBeNull()
  expect(slider.value).toBe('18')
})

it('adopts the latest published name on blur without resubmitting an already saved gesture', async () => {
  vi.useFakeTimers()
  const value = { username: 'Alex' }
  mutate.mockImplementation(async ops => { value.username = String(ops[0].value); return true })
  const form = { getSnapshot: () => ({ status: 'ready', value }), mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const view = render(page())
  const input = view.getByRole('textbox', { name: 'Username' }) as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'Ada' } })
  await act(async () => { vi.advanceTimersByTime(600) })
  expect(value.username).toBe('Ada')
  value.username = 'Bob'
  act(() => { loadPrefs() })
  act(() => { input.blur() })
  expect(mutate).toHaveBeenCalledOnce()
  expect(input.value).toBe('Bob')
})

it.each([true, false])('does not resubmit a conflicting username on blur (before reply: %s)', async early => {
  vi.useFakeTimers()
  let snapshot = { status: 'ready', revision: 12, value: { username: 'Alex' } }
  const reply = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(reply.promise)
  const form = { getSnapshot: () => snapshot, mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const view = render(page())
  const input = view.getByRole('textbox', { name: 'Username' }) as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'Ada' } })
  act(() => { vi.advanceTimersByTime(600) })
  expect(mutate).toHaveBeenCalledOnce()
  if (early) act(() => { input.blur() })
  snapshot = { ...snapshot, revision: 13, value: { username: 'Bob' } }
  await act(async () => { reply.resolve(false) })
  if (!early) await act(async () => { input.blur() })
  expect(mutate).toHaveBeenCalledOnce()
  expect(input.value).toBe('Bob')
  expect(readPrefs().username).toBe('Bob')
  expect(view.getByRole('alert').textContent).toMatch(/changed/i)
})

it.each([true, false])('cancels only the current draft after Enter (first write pending: %s)', async pending => {
  const reply = Promise.withResolvers<void>()
  const save = mutate.getMockImplementation()!
  mutate.mockImplementation(async ops => { await reply.promise; return save(ops) })
  const view = render(page())
  const input = view.getByRole('textbox', { name: 'Username' }) as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'Ada' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(mutate).toHaveBeenCalledOnce()
  input.focus()
  fireEvent.change(input, { target: { value: 'Adam' } })
  if (!pending) await act(async () => { reply.resolve() })
  fireEvent.keyDown(input, { key: 'Escape' })
  if (pending) await act(async () => { reply.resolve() })
  expect(mutate).toHaveBeenCalledOnce()
  expect(input.value).toBe('Ada')
  expect(readPrefs().username).toBe('Ada')
})

it.each(['17', '18', 'disconnect'])('checks the accepted earlier size, not the initial size, on recovery to %s', async restored => {
  let snapshot = { status: 'ready', revision: 12, value: { composerFontSize: '16' } }
  const first = Promise.withResolvers<boolean>()
  const second = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockImplementationOnce(async () => {
    snapshot = { ...snapshot, revision: 15, value: { composerFontSize: '19' } }
    return true
  })
  const form = { getSnapshot: () => snapshot, mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const view = render(page())
  const slider = view.container.querySelector<HTMLInputElement>('[data-dsh-claude-settings-row="composerFontSize"] input')!
  fireEvent.change(slider, { target: { value: '17' } })
  fireEvent.change(slider, { target: { value: '19' } })
  await act(async () => { first.resolve(true) })
  expect(slider.value).toBe('19')
  if (restored === 'disconnect') await act(async () => { second.reject(new Error('offline')) })
  else {
    snapshot = { ...snapshot, revision: 14, value: { composerFontSize: restored } }
    await act(async () => { second.resolve(false) })
  }
  const error = view.getByRole('alert')
  if (restored !== '18') {
    expect(slider.value).toBe('19')
    expect(readPrefs().composerFontSize).toBe('17')
    await act(async () => { within(error).getByRole('button').click() })
    expect(readPrefs().composerFontSize).toBe('19')
    expect(view.queryByRole('alert')).toBeNull()
  } else {
    expect(slider.value).toBe('18')
    expect(within(error).queryByRole('button')).toBeNull()
    expect(mutate).toHaveBeenCalledTimes(2)
  }
})

it.each([true, false])('never restores a rejected Enter when undoing the next autosave (slow first response: %s)', async slow => {
  vi.useFakeTimers()
  const reply = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(reply.promise)
  const view = render(page())
  const input = view.getByRole('textbox', { name: 'Username' }) as HTMLInputElement
  input.focus()
  fireEvent.change(input, { target: { value: 'Ada' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  input.focus()
  fireEvent.change(input, { target: { value: 'Adam' } })
  if (slow) await act(async () => { vi.advanceTimersByTime(600) })
  await act(async () => { reply.resolve(false) })
  if (!slow) await act(async () => { vi.advanceTimersByTime(600) })
  expect(readPrefs().username).toBe('Adam')
  await act(async () => { fireEvent.keyDown(input, { key: 'Escape' }) })
  expect(input.value).toBe('Alex')
  expect(readPrefs().username).toBe('Alex')
  expect(mutate.mock.calls.map(([ops]) => ops[0].value)).toEqual(['Ada', 'Adam', 'Alex'])
})
