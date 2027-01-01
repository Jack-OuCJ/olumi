// @vitest-environment jsdom
import { expect, it, onTestFinished, vi } from 'vitest'
import { createElement } from 'react'
import { render, fireEvent, within } from '@testing-library/react'
import { clampPrefs } from '../packages/contracts/src/prefs.ts'
import { controls } from '../packages/client/src/features/mascot/mascot.settings.ts'
import { createAccountRows } from '../packages/client/src/features/account/rows.ts'
import { installBrandSlots } from '../packages/client/src/features/brand/brand-slots.ts'
import settings from '../packages/client/src/features/settings/settings.copy.json'
import { createNavigation } from '../packages/client/src/features/settings/settings-navigation.ts'

vi.mock('../packages/client/src/shared/identity.ts', () => ({
  resolveDisplayName: () => 'Alex',
  resolveAvatarUrl: () => null,
}))
vi.mock('../packages/client/src/features/account/copy.ts', () => ({ copy: () => 'Settings' }))
// Mount the picker without generated animation tokens or a host modal layer.
vi.mock('../packages/client/src/shared/motion.ts', () => ({ motionMs: () => 0 }))
vi.mock('../packages/client/src/shared/modal-host.ts', () => ({
  createModalHost: () => ({ open: vi.fn(), close: vi.fn() }),
}))

it('keeps the account name static and delegates the settings action to the host', () => {
  const openSettings = vi.fn()
  const rows = createAccountRows({ hostMenu: { trigger: () => null, settingsTrigger: () => null, openSettings } })
  const menu = rows.buildHostContainer()
  rows.syncHeader(menu, null)
  expect(menu.textContent).toBe('Alex')
  expect(menu.querySelector('button, [role="button"], [tabindex]')).toBeNull()
  rows.buildSettingsItem().click()
  expect(openSettings).toHaveBeenCalledOnce()
})

it.each(['claude', 'deepseek'])('replaces all host marks for %s and restores them on disposal', brand => {
  document.body.setAttribute('data-dsh-claude-brand', brand)
  const identity = document.createElement('div')
  identity.setAttribute('data-dsh-claude-part', 'brand-identity')
  document.body.append(identity)
  const wrappers = ['brand-mark', 'rail-mark', 'brand-name', 'hero-mark'].map(part => {
    const seat = document.createElement('div')
    seat.setAttribute('data-dsh-claude-part', part)
    const wrapper = document.createElement('span')
    wrapper.style.display = 'contents'
    seat.append(wrapper)
    identity.append(seat)
    return wrapper
  })
  const dispose = installBrandSlots()
  try {
    expect(wrappers.map(node => node.style.display)).toEqual(['none', 'none', 'none', 'none'])
  } finally {
    dispose()
    identity.remove()
    document.body.removeAttribute('data-dsh-claude-brand')
  }
  expect(wrappers.every(node => node.style.display === 'contents')).toBe(true)
})

it('can choose both characters without artwork and offers preview even while the character is off', () => {
  document.body.setAttribute('data-dsh-claude-motion', 'reduced')
  onTestFinished(() => { document.body.removeAttribute('data-dsh-claude-motion') })
  const write = vi.fn()
  const picker = render(createElement(controls['mascot-picker'], { prefs: clampPrefs({ mascot: 'knitgirl' }), write, disabled: false }))
  try {
    const page = within(picker.container)
    expect(page.getByRole('button', { name: 'Warm tea girl' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(page.getByRole('button', { name: 'Young lady' }))
    expect(write).toHaveBeenCalledExactlyOnceWith({ mascot: 'claudegirl' })
    picker.rerender(createElement(controls['mascot-toggle'], { prefs: clampPrefs({ mascot: 'off' }), write, disabled: false }))
    expect(page.getByRole('button', { name: 'Preview actions' })).toBeTruthy()
    expect(write).toHaveBeenCalledOnce()
  } finally {
    picker.unmount()
  }
})

it('exposes six categories in one navigation list and keeps a single selection as the host changes', () => {
  const ids = ['general', 'appearance', 'conversation', 'composer', 'sidebar', 'motion'] as const
  const labels = [settings.tabGeneral, settings.tabAppearance, settings.tabConversation, settings.tabComposer, settings.tabSidebar, settings.tabMotion]
  const Navigation = createNavigation(ids.map((id, i) => ({ id, label: () => labels[i].en })))
  const rows = [{ id: 'general', label: 'General settings' }, { id: 'olumi-ui', label: 'Interface' }, { id: 'models', label: 'Models' }]
  const select = vi.fn()
  const search = vi.fn()
  const props = { active: 'olumi-ui', rows, select, search, query: '', bindSearch: vi.fn(), icon: () => null, clear: vi.fn(), unavailable: vi.fn() }
  const result = render(createElement(Navigation, props))
  onTestFinished(() => result.unmount())
  const page = within(result.container)
  expect(page.queryByRole('tablist')).toBeNull()
  expect(page.getAllByRole('button').map(button => button.textContent)).toEqual(['General settings', ...labels.map(label => label.en), 'Models'])
  for (const [index, category] of ids.entries()) {
    fireEvent.click(page.getByRole('button', { name: labels[index].en }))
    expect(select).toHaveBeenLastCalledWith('olumi-ui', category)
    result.rerender(createElement(Navigation, { ...props, category, rows: [{ id: 'late', label: 'Late' }, ...rows] }))
    expect(page.getAllByRole('button', { current: true }).map(button => button.textContent)).toEqual([labels[index].en])
  }
  const input = page.getByRole('searchbox')
  fireEvent.change(input, { target: { value: '字号' } })
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
  expect(search).toHaveBeenCalledWith('字号')
  expect(select).toHaveBeenCalledTimes(6)
})

it('keeps the six labels and sidebar mark without another page title or third-party branding', () => {
  expect(settings).not.toHaveProperty('title')
  expect([settings.tabGeneral, settings.tabAppearance, settings.tabConversation, settings.tabComposer,
    settings.tabSidebar, settings.tabMotion].map(label => label.zh)).toEqual(['通用', '外观', '对话', '输入', '侧栏', '动效'])
  expect(settings.brandLockupTitle.zh).toBe('显示侧栏标识')
  for (const locale of ['zh', 'en'] as const) {
    expect(settings.brandClaude[locale]).not.toBe(settings.brandDeepseek[locale])
    const lines = Object.values(settings).map(line => line[locale]).join('\n')
    expect(lines).not.toMatch(/Claude|DeepSeek|Anthropic|GitHub|回退|rewind|上传标志|brand mark|品牌名称|brand name/i)
  }
})
