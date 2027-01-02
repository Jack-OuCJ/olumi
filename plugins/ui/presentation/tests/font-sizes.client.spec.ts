// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { adoptPrefs, adoptSettingsForm, clearPrefsAttributes, disposePrefsBinding, readPrefs } from '../packages/client/src/core/prefs.ts'
import { ClaudeStyleSettingsSection } from '../packages/client/src/features/settings/settings.ts'
import { nativePatch, presentationPrefs } from '../packages/contracts/src/prefs.ts'

vi.mock('../packages/client/src/shared/visual-owner.ts', () => ({ pageOwner: () => null }))
vi.mock('../packages/engine/src/skin.ts', () => ({ skin: () => ({ stamp: 'data-dsh-claude-style' }) }))
vi.mock('virtual:dsh-claude-style/settings-controls', () => ({ ROW_CONTROLS: {} }))
vi.mock('virtual:dsh-claude-style/generated', () => ({ PALETTE_CARDS: [] }))
vi.mock('../packages/client/src/shared/motion.ts', () => ({ motionMs: () => 0 }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({ Tag: 'span' }))

function sizeResult(query: string) {
  return createElement(ClaudeStyleSettingsSection, {
    navigation: { rows: [], select: vi.fn(), unavailable: vi.fn(), clear: vi.fn(), query },
  })
}

afterEach(() => {
  clearPrefsAttributes()
  disposePrefsBinding()
  vi.unstubAllGlobals()
})

it('starts new drafts at the desktop body size and preserves an explicit composer size', () => {
  expect(presentationPrefs({}).composerFontSize).toBe('15')
  expect(presentationPrefs({ composerFontSize: '16' }).composerFontSize).toBe('16')
})

it('reopens independent size overrides without replacing the host defaults or existing choices', () => {
  const saved = { motion: 'full', interfaceFontSize: '120', sidebarBrand: false, modelDescriptions: false }
  const patch = nativePatch({ sidebarFontSize: '17', composerFontSize: '19', toolbarFontSize: '12', chatFontSize: '18', codeFontSize: '15' })
  const prefs = presentationPrefs({ ...saved, ...patch })
  expect(prefs).toMatchObject({ ...saved, ...patch })
  adoptPrefs(prefs)
  const property = (area: string) => document.body.style.getPropertyValue(`--olumi-${area}-font-size`)
  expect(['chat', 'composer', 'sidebar', 'toolbar', 'code'].map(property)).toEqual(['18px', '19px', '17px', '12px', '15px'])
  adoptPrefs(presentationPrefs({ ...prefs, composerFontSize: '16', sidebarFontSize: '' }))
  expect(['chat', 'composer', 'sidebar', 'toolbar', 'code'].map(property)).toEqual(['18px', '16px', '', '12px', '15px'])
  expect(document.body.style.getPropertyValue('--dsh-claude-interface-font-scale')).toBe('1.2')
  clearPrefsAttributes()
  expect(property('composer')).toBe('')
  expect(document.body.hasAttribute('data-dsh-claude-chat-font-size')).toBe(false)
})

it.each(['150', '160'])('allows a one-step edit from inherited scale %s and resetting to that scale', async (interfaceFontSize) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const rootNode = document.createElement('div')
  const root = createRoot(rootNode)
  const inherited = interfaceFontSize === '150' ? 20 : 21
  const value = { interfaceFontSize, sidebarFontSize: '', motion: 'full' }
  const form = { getSnapshot: () => ({ status: 'ready', value }), mutate: async ([op]: { value: string }[]) => {
    value.sidebarFontSize = op.value
    return true
  } }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const render = () => act(() => root.render(sizeResult('Sidebar size')))
  try {
    render()
    const slider = rootNode.querySelector('input')!
    expect(slider.valueAsNumber).toBe(inherited)
    await act(async () => { slider.value = String(inherited - 1); slider.dispatchEvent(new Event('change', { bubbles: true })) })
    render()
    expect(value.sidebarFontSize).toBe(String(inherited - 1))
    await act(async () => { rootNode.querySelector('button')!.click() })
    render()
    expect(value.sidebarFontSize).toBe('')
    expect(slider.valueAsNumber).toBe(inherited)
  } finally { act(() => root.unmount()) }
})

it('retains the last committed size when the tab closes during a slow write', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const value = { composerFontSize: '16', motion: 'full' }
  let release!: () => void
  let tail = new Promise<void>((resolve) => { release = resolve })
  const form = {
    getSnapshot: () => ({ status: 'ready', value }),
    mutate([op]: { value: string }[]) {
      tail = tail.then(() => { value.composerFontSize = op.value })
      return tail.then(() => true)
    },
  }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const render = () => act(() => root.render(sizeResult('Message input size')))
  try {
    render()
    const slider = host.querySelector('input')!
    for (const size of ['17', '19']) {
      act(() => { slider.value = size; slider.dispatchEvent(new Event('change', { bubbles: true })) })
    }
    expect(value.composerFontSize).toBe('16')
    act(() => root.render(null))
    await act(async () => { release(); await tail })
    render()
    expect(value.composerFontSize).toBe('19')
    expect(host.querySelector('input')!.value).toBe('19')
  } finally { act(() => root.unmount()) }
})

it('previews input, keeps a failed candidate for retry, then restores 15px', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const host = document.createElement('div')
  const root = createRoot(host)
  const value = { composerFontSize: '16', motion: 'full' }
  const mutate = vi.fn(async ([op]: { value: string }[]) => {
    value.composerFontSize = op.value
    return true
  }).mockResolvedValueOnce(false)
  const form = { getSnapshot: () => ({ status: 'ready', value }), mutate }
  adoptSettingsForm({ get: () => ({ get: () => form }), effect() {} })
  const render = () => act(() => root.render(sizeResult('Message input size')))
  try {
    render()
    const slider = host.querySelector('input')!
    expect(slider.value).toBe('16')
    act(() => {
      slider.value = '19'
      slider.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(host.querySelector('output')!.textContent).toContain('19')
    expect(host.querySelector<HTMLElement>('.dsh-claude-size-sample')!.style.fontSize).toBe('19px')
    expect(mutate).not.toHaveBeenCalled()
    await act(async () => { slider.dispatchEvent(new Event('change', { bubbles: true })) })
    expect(readPrefs().composerFontSize).toBe('16')
    expect(slider.value).toBe('19')
    const retry = host.querySelector<HTMLButtonElement>('[role=alert] button')!
    expect(retry.textContent).toBe('Retry')
    await act(async () => { retry.click() })
    render()
    expect(slider.value).toBe('19')
    expect(host.querySelector('[role=alert]')).toBeNull()
    expect(mutate).toHaveBeenCalledTimes(2)
    await act(async () => { host.querySelector('button')!.click() })
    expect(readPrefs().composerFontSize).toBe('15')
  } finally {
    act(() => root.unmount())
  }
})
