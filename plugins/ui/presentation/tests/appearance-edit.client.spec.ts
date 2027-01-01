// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { adoptSettingsForm, clearPrefsAttributes, disposePrefsBinding, loadPrefs, readPrefs } from '../packages/client/src/core/prefs.ts'
import { closeTypefacePopover, toggleTypefacePopover } from '../packages/client/src/features/settings/typeface-popover.ts'
import { ClaudeStyleSettingsSection } from '../packages/client/src/features/settings/settings.ts'
import { install as quickProviders } from '../packages/client/src/features/settings/quick-providers.ts'
import { PaletteEditor } from '../packages/client/src/features/settings/palette-editor.ts'
import { closePaletteManager, openPaletteManager } from '../packages/client/src/features/settings/palette-manager.ts'

// Exercise the actual form binding without mounting the theme or its generated feature registry.
vi.mock('../packages/client/src/shared/visual-owner.ts', () => ({ pageOwner: () => 'skin' }))
vi.mock('../packages/client/src/shared/motion.ts', () => ({ motionMs: () => 0 }))
vi.mock('../packages/client/src/shared/segment-group.ts', () => ({ ClaudeStyleSegmentGroup: 'div', useSlidingPill() {} }))
vi.mock('../packages/client/src/features/settings/settings-controls.ts', () => ({
  createSettingsControls: () => ({ segment: () => null }),
  tabRows: (_tab: unknown, view: { username: React.InputHTMLAttributes<HTMLInputElement>; feedback?(id: string): React.ReactNode }) =>
    [createElement('input', { key: 'username', ...view.username }), view.feedback?.('username')],
}))
vi.mock('../packages/client/src/features/settings/settings-tab-general.ts', () => ({
  createSettingsGeneralTab: () => ({ id: 'general', label: () => 'General' }),
}))
vi.mock('../packages/client/src/features/settings/settings-tab-appearance.ts', () => ({
  createSettingsAppearanceTab: () => ({ id: 'appearance', label: () => 'Appearance' }),
}))
vi.mock('../packages/client/src/shared/modal-host.ts', () => ({
  ModalFrame: ({ children, close }: { children: React.ReactNode; close(): void }) => createElement('div', {}, children,
    createElement('button', { onClick: close }, 'Close panel')),
  createModalHost(_name: string, component: React.ComponentType<{ edit?: string; close(): void }>) {
    let host: HTMLDivElement
    let root: ReturnType<typeof createRoot> | undefined
    const close = () => { root?.unmount(); root = undefined; host?.remove() }
    return {
      open(props: { edit?: string }) {
        host = document.createElement('div')
        document.body.append(host)
        root = createRoot(host)
        root.render(createElement(component, { ...props, close }))
      },
      close,
    }
  },
}))
vi.mock('../packages/client/src/shared/palette-colours.ts', async () => {
  const pair = { light: '#000000', dark: '#ffffff' }
  return {
    ...await import('../packages/client/src/shared/oklch.ts'),
    presetCard: () => ({ edges: 'surface' }),
    schemeColours: () => ({ accent: '#dd8833', background: pair, text: pair, code: pair, link: pair }),
  }
})

const mutate = vi.fn<(ops: { path: string[], value: unknown }[], expected?: number) => Promise<boolean>>()
const anchor = document.createElement('button')
let savedFonts: { uiFont: string; fontUi: string[] }
let savedSchemes: string[]
let revision: number
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('reportError', (error: unknown) => { throw error })
  document.body.append(anchor)
  mutate.mockReset().mockResolvedValue(true)
  savedFonts = { uiFont: 'Inter', fontUi: ['Arial'] }
  savedSchemes = [JSON.stringify({ id: 'mine', name: 'Ocean', base: 'deepseek' })]
  revision = 1
  const value = { motion: 'off', paletteSchemes: savedSchemes, codeFont: 'Consolas' }
  const form = { getSnapshot: () => ({ status: 'ready', revision, value: { ...value, ...savedFonts } }), mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
})
afterEach(async () => {
  await act(async () => { closeTypefacePopover(); closePaletteManager() })
  anchor.remove()
  clearPrefsAttributes()
  disposePrefsBinding()
  vi.unstubAllGlobals()
})

async function picker() {
  await act(async () => { toggleTypefacePopover('ui', anchor) })
  return document.querySelector<HTMLInputElement>('[role="dialog"] input')!
}

function type(input: HTMLInputElement, value: string, isComposing = false) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing }))
  })
}

function key(input: EventTarget, key: string, isComposing = false) {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, isComposing })
  act(() => { input.dispatchEvent(event) })
  return event
}

it('restores the product code font, not an empty host stack', async () => {
  await act(async () => { toggleTypefacePopover('code', anchor) })
  await act(async () => { document.querySelector<HTMLButtonElement>('[role="dialog"] [data-action="reset"]')!.click() })
  expect(mutate.mock.calls[0][0]).toEqual([
    { op: 'set', path: ['fontCode'], value: [] },
    { op: 'set', path: ['codeFont'], value: 'Maple Mono' },
  ])
})

it('does not add a font or close the picker while choosing an IME candidate', async () => {
  const input = await picker()
  type(input, '宋体', true)
  expect(key(input, 'Enter', true).defaultPrevented).toBe(false)
  key(input, 'Escape', true)
  expect(mutate).not.toHaveBeenCalled()
  expect(document.activeElement).toBe(input)
  await act(async () => { key(input, 'Enter') })
  expect(mutate).toHaveBeenCalledOnce()
})

it('handles Escape in the provider menu before search or the settings layer', () => {
  const ui: Parameters<typeof quickProviders>[1] = { retire: vi.fn() }
  const dispose = quickProviders({ get() {}, effect() {} }, ui)
  try {
    ui.quickProviders!.toggle(anchor, vi.fn())
    expect(key(document, 'Escape', true).defaultPrevented).toBe(false)
    expect(ui.quickProviders!.isOpen()).toBe(true)
    expect(key(document, 'Escape').defaultPrevented).toBe(true)
    expect(ui.quickProviders!.isOpen()).toBe(false)
    expect(document.activeElement).toBe(anchor)
  } finally {
    dispose()
  }
})

it('keeps username focus and saves only after composition finishes', async () => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => { root.render(createElement(ClaudeStyleSettingsSection, {})) })
    const input = host.querySelector('input')!
    input.focus()
    type(input, '张', true)
    key(input, 'Enter', true)
    expect(document.activeElement).toBe(input)
    expect(mutate).not.toHaveBeenCalled()
    type(input, '张三')
    await act(async () => { key(input, 'Enter') })
    expect(mutate).toHaveBeenCalledOnce()
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

it('retains a rejected username and retries the same candidate in place', async () => {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  try {
    await act(async () => { root.render(createElement(ClaudeStyleSettingsSection, {})) })
    const input = host.querySelector('input')!
    input.focus()
    mutate.mockResolvedValueOnce(false)
    type(input, 'Ada')
    await act(async () => { key(input, 'Enter') })
    expect(input.value).toBe('Ada')
    const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button')
    expect(retry).toBeTruthy()
    await act(async () => { retry!.click() })
    expect(mutate).toHaveBeenCalledTimes(2)
    expect(mutate.mock.calls[1][0]).toEqual(mutate.mock.calls[0][0])
    expect(host.querySelector('[role="alert"]')).toBeNull()
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})

it.each(['close', 'Escape', 'pointercancel', 'detached anchor'])('cancels font reorder on %s before a late pointerup', async reason => {
  const input = await picker()
  const row = document.querySelector('[role="listitem"]')!
  const add = vi.spyOn(document, 'addEventListener')
  const remove = vi.spyOn(document, 'removeEventListener')
  const pointer = (target: EventTarget, name: string, clientY: number) => {
    target.dispatchEvent(new PointerEvent(name, { bubbles: true, pointerId: 7, clientY }))
  }
  act(() => { pointer(row, 'pointerdown', 0); pointer(document, 'pointermove', 100) })
  expect(row.hasAttribute('data-dragging')).toBe(true)
  await act(async () => {
    if (reason === 'Escape') key(input, 'Escape')
    else if (reason === 'pointercancel') pointer(document, 'pointercancel', 100)
    else if (reason === 'detached anchor') anchor.remove()
    else closeTypefacePopover()
    pointer(document, 'pointerup', 100)
  })
  expect(mutate).not.toHaveBeenCalled()
  for (const name of ['pointermove', 'pointerup', 'pointercancel']) {
    const registration = add.mock.calls.find(([type]) => type === name)
    expect(registration).toBeDefined()
    expect(remove).toHaveBeenCalledWith(...registration!)
  }
  vi.restoreAllMocks()
})

it.each(['rejected', 'thrown'])('keeps typed font on %s host mutation and retries once', async failure => {
  const input = await picker()
  type(input, 'My Font')
  if (failure === 'rejected') mutate.mockResolvedValueOnce(false)
  else mutate.mockRejectedValueOnce(new Error('offline'))
  await act(async () => { key(input, 'Enter'); key(input, 'Enter') })
  expect(input.value).toBe('My Font')
  expect(mutate).toHaveBeenCalledOnce()
  const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!
  await act(async () => { retry.click(); retry.click() })
  expect(mutate).toHaveBeenCalledTimes(2)
  expect(input.value).toBe('')
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it('does not overwrite a new fallback font when retrying a rejected stack change', async () => {
  const input = await picker()
  type(input, 'My Font')
  mutate.mockResolvedValueOnce(false)
  await act(async () => { key(input, 'Enter') })
  const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!
  savedFonts.fontUi.push('Updated')
  act(() => loadPrefs())
  await act(async () => { retry.click() })
  expect(mutate).toHaveBeenCalledOnce()
  expect(readPrefs().fontUi).toEqual(['Inter', 'Arial', 'Updated'])
  expect(document.querySelector('[role="alert"] button')).toBeNull()
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/已更改|changed/)
  expect(input.value).toBe('My Font')
  await act(async () => { key(input, 'Enter') })
  expect(mutate).toHaveBeenLastCalledWith(expect.arrayContaining([
    { op: 'set', path: ['fontUi'], value: ['Arial', 'Updated', 'My Font'] },
  ]))
})

it('does not restore the old font family after a separate reset succeeds', async () => {
  const input = await picker()
  type(input, 'My Font')
  mutate.mockResolvedValueOnce(false)
  await act(async () => { key(input, 'Enter') })
  const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!
  savedFonts = { uiFont: '', fontUi: [] }
  act(() => loadPrefs())
  await act(async () => { retry.click() })
  expect(mutate).toHaveBeenCalledOnce()
  expect(readPrefs().fontUi).toEqual([])
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/已更改|changed/)
})

it('does not clear newer input when an earlier font save completes', async () => {
  const input = await picker()
  const pending = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(pending.promise)
  type(input, 'First')
  key(input, 'Enter')
  expect(input.value).toBe('First')
  type(input, 'Next')
  await act(async () => { pending.resolve(true) })
  expect(input.value).toBe('Next')
})

it('does not offer to replay an outdated font addition after the query changes', async () => {
  const input = await picker()
  const pending = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(pending.promise)
  type(input, 'First')
  key(input, 'Enter')
  type(input, 'Next')
  await act(async () => { pending.resolve(false) })
  expect(document.querySelector('[role="alert"] button')).toBeNull()
  expect(input.value).toBe('Next')
  await act(async () => { key(input, 'Enter') })
  expect(mutate).toHaveBeenCalledTimes(2)
})

it('does not lose a rejected palette draft by applying the previously saved version', async () => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const use = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Use')!
  mutate.mockResolvedValueOnce(false)
  await act(async () => { type(input, 'Ocean blue') })
  await act(async () => { use().click() })
  expect(mutate).toHaveBeenCalledOnce()
  expect(input.value).toBe('Ocean blue')
  expect(use().disabled).toBe(true)
  const retry = document.querySelector<HTMLButtonElement>('[role="alert"] button')!
  await act(async () => { retry.click() })
  expect(mutate).toHaveBeenCalledTimes(2)
  expect(use().disabled).toBe(false)
  expect(document.querySelector('[role="alert"]')).toBeNull()
})

it.each(['retry', 'edit', 'idle'])('renames against the latest palette after another window changes the accent (%s)', async phase => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  if (phase !== 'idle') {
    mutate.mockResolvedValueOnce(false)
    await act(async () => { type(input, 'Blue') })
  }
  savedSchemes[0] = JSON.stringify({ id: 'mine', name: 'Ocean', base: 'deepseek', accent: '#112233' })
  act(() => loadPrefs())
  if (phase === 'retry') {
    await act(async () => { document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click() })
    expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/已更改|changed/)
    expect(mutate).toHaveBeenCalledOnce()
  }
  await act(async () => { type(input, 'Blue bay') })
  expect(mutate).toHaveBeenLastCalledWith(expect.arrayContaining([
    expect.objectContaining({ path: ['paletteSchemeOverrides'], value: [expect.stringContaining('"accent":"#112233"')] }),
  ]), revision)
})

it('keeps spaces between words while the mirror trims a partially typed name', async () => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  input.focus()
  await act(async () => { type(input, 'Ocean ') })
  expect(input.value).toBe('Ocean ')
  await act(async () => { type(input, input.value + 'blue') })
  expect(mutate).toHaveBeenLastCalledWith(expect.arrayContaining([
    expect.objectContaining({ path: ['paletteSchemeOverrides'], value: [expect.stringContaining('Ocean blue')] }),
  ]), revision)
})

it('does not restore a committed draft after another window resets the scheme', async () => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const original = savedSchemes[0]
  mutate.mockImplementationOnce(async () => {
    savedSchemes[0] = JSON.stringify({ id: 'mine', name: 'Sky', base: 'deepseek' })
    return true
  })
  await act(async () => { type(input, 'Sky') })
  expect(input.value).toBe('Sky')
  savedSchemes[0] = original
  act(() => loadPrefs())
  expect(input.value).toBe('Ocean')
})

it.each(['own', 'external', 'rejected', 'reset'])('checks the last accepted write when retrying a burst of edits (%s)', async origin => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const first = Promise.withResolvers<boolean>()
  const last = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise)
  type(input, 'Ocean1')
  type(input, 'Ocean12')
  await act(async () => { first.resolve(origin !== 'rejected') })
  if (origin === 'own' || origin === 'external') savedSchemes[0] = JSON.stringify({ id: 'mine', name: origin === 'external' ? 'Another' : 'Ocean1', base: 'deepseek' })
  await act(async () => { last.resolve(false) })
  expect(input.value).toBe('Ocean12')
  await act(async () => { document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click() })
  const changedElsewhere = origin === 'external' || origin === 'reset'
  expect(mutate).toHaveBeenCalledTimes(changedElsewhere ? 2 : 3)
  if (changedElsewhere) expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/已更改|changed/)
  else expect(document.querySelector('[role="alert"]')).toBeNull()
})

it.each(['accepted', 'reset', 'reset-direct', 'offline', 'reconnected', 'changed'])('uses the same conflict check for the next colour and retry (%s)', async scenario => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const first = Promise.withResolvers<boolean>()
  const last = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise)
  type(input, 'Ocean1')
  type(input, 'Ocean12')
  await act(async () => { first.resolve(true) })
  const accepted = JSON.stringify({ id: 'mine', name: 'Ocean1', base: 'deepseek' })
  const retry = async () => act(async () => { document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click() })
  if (scenario === 'offline' || scenario === 'reconnected' || scenario === 'changed') {
    await act(async () => { last.reject(Error('transport')) })
    if (scenario !== 'offline') {
      revision++
      if (scenario === 'reconnected') savedSchemes[0] = accepted
      act(() => loadPrefs())
    }
    await retry()
    expect(mutate).toHaveBeenCalledTimes(scenario === 'changed' ? 2 : 3)
    if (scenario === 'changed') expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/已更改|changed/)
    else expect(document.querySelector('[role="alert"]')).toBeNull()
    return
  }
  if (scenario === 'accepted') savedSchemes[0] = accepted
  revision++
  await act(async () => { last.resolve(false) })
  if (scenario === 'reset') await retry()
  expect(mutate).toHaveBeenCalledTimes(2)
  await act(async () => { type(document.querySelector<HTMLInputElement>('input[type="color"]')!, '#223344') })
  const name = scenario === 'accepted' ? 'Ocean12' : 'Ocean'
  expect(mutate).toHaveBeenLastCalledWith(expect.arrayContaining([
    expect.objectContaining({ path: ['paletteSchemeOverrides'], value: [JSON.stringify({ id: 'mine', name, base: 'deepseek', accent: '#223344' })] }),
  ]), revision)
})

it('submits only the latest waiting name using the revision of the preceding acceptance', async () => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const first = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(first.promise)
  type(input, 'Ocean1')
  type(input, 'Ocean12')
  type(input, 'Ocean123')
  expect(mutate).toHaveBeenCalledOnce()
  revision++
  savedSchemes[0] = JSON.stringify({ id: 'mine', name: 'Ocean1', base: 'deepseek' })
  await act(async () => { first.resolve(true) })
  expect(mutate).toHaveBeenCalledTimes(2)
  expect(mutate).toHaveBeenLastCalledWith(expect.arrayContaining([
    expect.objectContaining({ path: ['paletteSchemeOverrides'], value: [expect.stringContaining('Ocean123')] }),
  ]), revision)
})

it.each(['accepted', 'refused', 'dispose'])('protects the pending final edit on close (%s)', async outcome => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const close = () => Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Close panel')!.click()
  const first = Promise.withResolvers<boolean>()
  const last = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(first.promise).mockReturnValueOnce(last.promise)
  type(input, 'Ocean1')
  type(input, 'Ocean12')
  type(input, 'Ocean123')
  act(() => { if (outcome === 'dispose') closePaletteManager(); else close() })
  expect(input.isConnected).toBe(outcome !== 'dispose')
  revision++
  savedSchemes[0] = JSON.stringify({ id: 'mine', name: 'Ocean1', base: 'deepseek' })
  await act(async () => { first.resolve(true) })
  if (outcome === 'dispose') {
    expect(mutate).toHaveBeenCalledOnce()
    return
  }
  expect(document.querySelector('[role="status"]')?.textContent).toMatch(/Saving|正在保存/)
  expect(mutate).toHaveBeenCalledTimes(2)
  expect(mutate).toHaveBeenLastCalledWith(expect.arrayContaining([
    expect.objectContaining({ path: ['paletteSchemeOverrides'], value: [expect.stringContaining('Ocean123')] }),
  ]), revision)
  act(close)
  expect(input.isConnected).toBe(true)
  if (outcome === 'refused') {
    await act(async () => { last.resolve(false) })
    expect(input.value).toBe('Ocean123')
    expect(document.querySelector('[role="alert"] button')).not.toBeNull()
    return
  }
  savedSchemes[0] = JSON.stringify({ id: 'mine', name: 'Ocean123', base: 'deepseek' })
  revision++
  await act(async () => { last.resolve(true) })
  act(close)
  expect(input.isConnected).toBe(false)
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  expect(document.querySelector<HTMLInputElement>('input[type="text"]')!.value).toBe('Ocean123')
})

it('does not write queued old colours under a revision published by a pending recovery', async () => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const recover = Promise.withResolvers<void>()
  const started = Promise.withResolvers<void>()
  let stored = JSON.stringify({ id: 'mine', name: 'Ocean', base: 'deepseek', accent: '#112233' })
  let tail = Promise.resolve(false)
  // The shared form copies operations now, but evaluates an omitted fence
  // when the request reaches the front of the queue.
  mutate.mockImplementation((ops, expected) => {
    const copy = structuredClone(ops)
    return tail = tail.then(async () => {
      if ((expected ?? revision) !== 2) {
        started.resolve()
        await recover.promise
        revision = 2
        savedSchemes[0] = stored
        loadPrefs()
        return false
      }
      const entries = copy.find(op => op.path[0] === 'paletteSchemeOverrides')!.value
      if (!Array.isArray(entries)) throw Error('expected a palette list')
      stored = entries[0]
      return true
    })
  })
  type(input, 'Ocean1')
  await started.promise
  type(input, 'Ocean12')
  await act(async () => { recover.resolve(); await tail })
  expect(JSON.parse(stored).accent).toBe('#112233')
  expect(input.value).toBe('Ocean12')
  expect(document.querySelector('[role="alert"]')).not.toBeNull()
})

it.each(['edit', 'retry'])('keeps the local name and another scheme’s newer record on %s', async action => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  mutate.mockResolvedValueOnce(false)
  await act(async () => { type(input, 'Ocean12') })
  const other = JSON.stringify({ id: 'other', name: 'New', base: 'deepseek' })
  savedSchemes.push(other)
  revision++
  act(() => loadPrefs())
  await act(async () => {
    if (action === 'edit') type(document.querySelector<HTMLInputElement>('input[type="color"]')!, '#223344')
    else document.querySelector<HTMLButtonElement>('[role="alert"] button')!.click()
  })
  expect(mutate).toHaveBeenCalledTimes(2)
  expect(mutate).toHaveBeenLastCalledWith(expect.arrayContaining([
    expect.objectContaining({ path: ['paletteSchemeOverrides'], value: expect.arrayContaining([expect.stringContaining('Ocean12'), other]) }),
  ]), revision)
})

it('does not show an unsaved new scheme when creation fails', async () => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  expect(input.value).toBe('Ocean')
  mutate.mockResolvedValueOnce(false)
  const add = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'New scheme')!
  await act(async () => { add.click(); add.click() })
  expect(document.querySelector('input[type="text"]')).toBe(input)
  expect(mutate).toHaveBeenCalledOnce()
  expect(document.querySelector('[role="alert"] button')).not.toBeNull()
})

it('keeps the same editor through the optimistic mirror update of a refused delete', async () => {
  await act(async () => { openPaletteManager({ edit: 'mine' }) })
  const input = document.querySelector<HTMLInputElement>('input[type="text"]')!
  const pending = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(pending.promise)
  const button = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'Delete')!
  act(() => button.click())
  act(() => button.click())
  act(() => loadPrefs())
  expect(document.querySelector('input[type="text"]')).toBe(input)
  await act(async () => { pending.resolve(false) })
  expect(document.querySelector('input[type="text"]')).toBe(input)
  expect(document.querySelector('[role="alert"] button')).not.toBeNull()
})

it.each(['copy', 'delete', 'rename'])('retains the scheme editor after failed %s until retry succeeds', async action => {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const open = vi.fn()
  const leave = vi.fn()
  try {
    await act(async () => { root.render(createElement(PaletteEditor, { prefs: readPrefs(), id: 'mine', created: undefined, enter: null, open, leave })) })
    const input = host.querySelector<HTMLInputElement>('input[type="text"]')!
    const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent === label)!
    mutate.mockResolvedValueOnce(false)
    if (action === 'delete') act(() => button('Delete').click())
    await act(async () => {
      if (action === 'rename') type(input, 'Ocean blue')
      else {
        const target = button(action === 'copy' ? 'Duplicate' : 'Confirm delete')
        target.click(); target.click()
      }
    })
    expect(open).not.toHaveBeenCalled()
    expect(leave).not.toHaveBeenCalled()
    expect(input.value).toBe(action === 'rename' ? 'Ocean blue' : 'Ocean')
    expect(mutate).toHaveBeenCalledOnce()
    const retry = host.querySelector<HTMLButtonElement>('[role="alert"] button')!
    await act(async () => { retry.click(); retry.click() })
    expect(mutate).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenCalledTimes(action === 'copy' ? 1 : 0)
    expect(leave).toHaveBeenCalledTimes(action === 'delete' ? 1 : 0)
    expect(host.querySelector('[role="alert"]')).toBeNull()
  } finally {
    act(() => root.unmount())
    host.remove()
  }
})
