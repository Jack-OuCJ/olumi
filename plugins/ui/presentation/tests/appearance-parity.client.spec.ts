// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createAccountRows } from '../packages/client/src/features/account/rows.ts'
import { installBrandSlots } from '../packages/client/src/features/brand/brand-slots.ts'
import settings from '../packages/client/src/features/settings/settings.copy.json'

vi.mock('../packages/client/src/shared/identity.ts', () => ({
  resolveDisplayName: () => 'Alex',
  resolveAvatarUrl: () => null,
}))
vi.mock('../packages/client/src/features/account/copy.ts', () => ({ copy: () => 'Settings' }))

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

it('names the advanced page separately and offers colour choices without third-party branding', () => {
  expect(settings.title).toEqual({ zh: '外观与布局', en: 'Appearance and layout' })
  for (const locale of ['zh', 'en'] as const) {
    expect(settings.brandClaude[locale]).not.toBe(settings.brandDeepseek[locale])
    const lines = Object.values(settings).map(line => line[locale]).join('\n')
    expect(lines).not.toMatch(/Claude|DeepSeek|Anthropic|GitHub|回退|rewind|上传标志|brand mark|品牌名称|brand name/i)
  }
})
