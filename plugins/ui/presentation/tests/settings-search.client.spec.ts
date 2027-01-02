// @vitest-environment jsdom
import { createElement, createRef, Fragment } from 'react'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { clampPrefs } from '../packages/contracts/src/prefs.ts'
import { setFeatureRegistry, type FeatureSettingsRow } from '../packages/client/src/core/feature.ts'
import { createSettingsControls, headerAside, tabRows, type SettingsView } from '../packages/client/src/features/settings/settings-controls.ts'
import { createSettingsConversationTab } from '../packages/client/src/features/settings/settings-tab-conversation.ts'
import { createSettingsGeneralTab } from '../packages/client/src/features/settings/settings-tab-general.ts'
import { createSettingsAppearanceTab } from '../packages/client/src/features/settings/settings-tab-appearance.ts'
import { createSettingsMotionTab } from '../packages/client/src/features/settings/settings-tab-motion.ts'
import { createSettingsSidebarTab } from '../packages/client/src/features/settings/settings-tab-sidebar.ts'
import status from '../packages/client/src/features/sidebar-status/sidebar-status.manifest.ts'
import statusCopy from '../packages/client/src/features/sidebar-status/sidebar-status.copy.json'
import { createSettingsComposerTab } from '../packages/client/src/features/settings/settings-tab-composer.ts'
import { install as installQuickProviders } from '../packages/client/src/features/settings/quick-providers.ts'
import composer from '../packages/client/src/features/composer/composer.manifest.ts'
import composerCopy from '../packages/client/src/features/composer/composer.copy.json'
import model from '../packages/client/src/features/model/model-picker.manifest.ts'
import modelCopy from '../packages/client/src/features/model/model.copy.json'
import turnNav from '../packages/client/src/features/turn-nav/turn-nav.manifest.ts'
import turnCopy from '../packages/client/src/features/turn-nav/turn-nav.copy.json'
import send from '../packages/client/src/features/chat-send/send-flight.manifest.ts'
import sendCopy from '../packages/client/src/features/chat-send/chat-send.copy.json'
import stats from '../packages/client/src/features/context-stats/context-stats.manifest.ts'
import statsCopy from '../packages/client/src/features/context-stats/context-stats.copy.json'

vi.mock('virtual:dsh-claude-style/settings-controls', async () => ({ ROW_CONTROLS: {
  chatSend: (await import('../packages/client/src/features/chat-send/chat-send.settings.ts')).controls,
  contextStats: (await import('../packages/client/src/features/context-stats/context-stats.settings.ts')).controls,
} }))
vi.mock('../packages/client/src/features/context-stats/billing-editor.ts', () => ({ unpricedModels: () => [] }))
vi.mock('../packages/client/src/shared/motion.ts', () => ({ motionMs: () => 1000 }))
vi.mock('virtual:dsh-claude-style/generated', () => ({ PALETTE_CARDS: [] }))
vi.mock('../packages/client/src/features/settings/palette-manager.ts', () => ({ openPaletteManager: vi.fn() }))
vi.mock('../packages/client/src/features/settings/typeface-popover.ts', () => ({
  subscribeTypefacePopover: () => () => {}, activeTypefacePopoverRole: () => null, defaultFontStack: () => [],
}))
vi.mock('../packages/client/src/core/prefs.ts', () => ({ motionReduced: () => false, readPrefs: () => clampPrefs({}), prefsRevision: () => 1 }))
vi.mock('../packages/engine/src/bus.ts', () => ({ observeSize: () => () => {}, subscribeMutations: () => () => {} }))
const locale = vi.hoisted(() => ({ active: 'zh' }))
vi.mock('../packages/engine/src/host.ts', () => ({ hostLocale: () => ({ getSnapshot: () => locale }) }))
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => ({ Tag: 'span' }))

beforeEach(() => {
  Object.defineProperty(document, 'fonts', { value: { status: 'loaded' }, configurable: true })
})

afterEach(() => {
  cleanup()
  setFeatureRegistry([])
  locale.active = 'zh'
})

function settingsView(): SettingsView {
  return {
    prefs: clampPrefs({}), controls: createSettingsControls(), write: vi.fn(),
    aside(parent) { return headerAside(parent, this) },
    quickTrigger: createRef(), quickProviderApi: () => null,
    username: { value: 'private-name', onChange: vi.fn(), onBlur: vi.fn(), onCompositionStart: vi.fn(), onCompositionEnd: vi.fn(), onKeyDown: vi.fn() },
  }
}

// Project the same data as the bundle: inferred optional keys of disjoint choice maps are not entries.
function registryRows(rows: typeof composer.settingsRows | typeof stats.settingsRows): FeatureSettingsRow[] {
  return rows.map(({ choiceLabels, ...row }) => ({
    ...row,
    choiceLabels: choiceLabels && Object.fromEntries(Object.entries(choiceLabels).filter((entry): entry is [string, string] => entry[1] !== undefined)),
  }))
}

const composerFeature = { ...composer, settingsRows: registryRows(composer.settingsRows), copy: composerCopy, chunk: composer.id }

it('filters the live manifest by the current locale and keeps its real choice controls', () => {
  setFeatureRegistry([{ ...turnNav, copy: turnCopy, chunk: turnNav.id }])
  const view = settingsView()
  const tab = createSettingsConversationTab()
  const result = render(createElement(Fragment, null, tabRows(tab, view, ' 消息导航 ')))
  const page = within(result.container)
  expect(page.getByRole('heading').textContent).toBe('对话 · 对话流')
  expect(page.getByText('消息导航位置')).toBeTruthy()
  fireEvent.click(page.getByRole('button', { name: '右侧居中' }))
  expect(view.write).toHaveBeenCalledExactlyOnceWith({ turnNavPosition: 'right-center' })
  const toggle = page.getByRole('switch', { name: '消息导航' })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  fireEvent.click(toggle)
  expect(view.write).toHaveBeenLastCalledWith({ turnNavEnabled: false })
  locale.active = 'en'
  expect(tabRows(tab, view, '消息导航')).toEqual([])
  result.rerender(createElement(Fragment, null, tabRows(tab, view, '  NAVIGATOR ')))
  expect(page.getByRole('heading').textContent).toBe('Chat · Transcript')
  expect(page.getByText('Message navigator position')).toBeTruthy()
})

it('keeps only the quick-provider parent chain, including its disabled reason and fold condition', () => {
  setFeatureRegistry([composerFeature, { ...model, copy: modelCopy, chunk: model.id }])
  const view = settingsView()
  const tab = createSettingsComposerTab()
  view.prefs = clampPrefs({ modelPicker: true, composerScope: 'off', quickProviders: ['private-provider'] })
  const result = render(createElement(Fragment, null, tabRows(tab, view, '快捷供应商')))
  const page = within(result.container)
  expect(page.getByRole('heading').textContent).toBe('输入 · 输入框与模型')
  expect(page.getByText('重绘输入框')).toBeTruthy()
  expect(page.getByRole('switch', { name: '重绘模型选择器' }).hasAttribute('disabled')).toBe(true)
  expect(page.getByText('「重绘输入框」设为「关闭」时不生效。')).toBeTruthy()
  expect(page.getByText('快捷供应商')).toBeTruthy()
  expect(view.quickTrigger.current?.disabled).toBe(true)
  expect(page.queryByText('模型描述')).toBeNull()
  expect(tabRows(tab, view, 'private-provider')).toEqual([])
  view.prefs = clampPrefs({ modelPicker: true, composerScope: 'all' })
  view.quickProviderApi = vi.fn(() => null)
  result.rerender(createElement(Fragment, null, tabRows(tab, view, '一级列表中置顶')))
  fireEvent.click(view.quickTrigger.current!)
  expect(view.quickProviderApi).toHaveBeenCalledOnce()
  view.prefs = clampPrefs({ modelPicker: false })
  expect(tabRows(tab, view, '快捷供应商')).toEqual([])
  expect(tabRows(tab, view, '模型描述')).toEqual([])
})

it('keeps quick-provider drafts across menu opens, supports keyboard selection and releases the filtered trigger', () => {
  const unsubscribe = vi.fn()
  const ui: Parameters<typeof installQuickProviders>[1] = {
    retire: vi.fn(),
    model: {
      providers: () => [{ id: 'a', name: 'Alpha', count: 1 }, { id: 'b', name: 'Beta', count: 2 }],
      onProviders: () => unsubscribe,
      provider: () => null, close() {}, seatBox: () => null, seatPart: () => null, trigger: () => null,
      effort: () => null, effortSpeed: () => null, named: () => false, pickEffort() {}, teardown() {},
    },
  }
  const dispose = installQuickProviders({ get() {}, effect() {} }, ui)
  try {
    const tab = createSettingsComposerTab()
    const view = settingsView()
    view.prefs = clampPrefs({ modelPicker: true, composerScope: 'all' })
    view.quickProviderApi = () => ui.quickProviders ?? null
    const rows = (query = '快捷供应商') => createElement(Fragment, null, tabRows(tab, view, query))
    const result = render(rows())
    const trigger = view.quickTrigger.current!
    const page = within(document.body)
    const choices = () => page.getAllByRole('menuitemcheckbox')
    fireEvent.click(trigger)
    fireEvent.click(choices()[0])
    expect(view.write).toHaveBeenCalledWith({ quickProviders: ['a'] })
    // Only the page sees the pending/failed draft; the persisted snapshot still holds [].
    view.prefs = { ...view.prefs, quickProviders: ['a'] }
    result.rerender(rows())
    expect.soft(choices()[0].getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(choices()[0], { key: 'Escape' })
    expect(document.activeElement).toBe(trigger)
    fireEvent.click(trigger)
    expect.soft(choices()[0].getAttribute('aria-checked')).toBe('true')
    fireEvent.click(choices()[1])
    expect.soft(view.write).toHaveBeenLastCalledWith({ quickProviders: ['a', 'b'] })
    result.rerender(rows('消息导航'))
    expect.soft(page.queryByRole('menu')).toBeNull()
    expect.soft(unsubscribe).toHaveBeenCalledTimes(2)
    result.rerender(rows())
    const next = view.quickTrigger.current!
    next.focus()
    fireEvent.keyDown(next, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(choices()[0])
    fireEvent.keyDown(choices()[0], { key: 'ArrowDown' })
    expect(document.activeElement).toBe(choices()[1])
    fireEvent.keyDown(choices()[1], { key: 'Enter', isComposing: true })
    expect(view.write).toHaveBeenCalledTimes(2)
    fireEvent.keyDown(choices()[1], { key: 'Enter' })
    expect(view.write).toHaveBeenCalledTimes(3)
    expect(view.write).toHaveBeenLastCalledWith({ quickProviders: ['a', 'b'] })
    expect(document.activeElement).toBe(choices()[1])
    fireEvent.keyDown(choices()[1], { key: 'Tab' })
    expect(page.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(next)
    fireEvent.click(next)
    view.prefs = { ...view.prefs, composerScope: 'off' }
    result.rerender(rows())
    expect(page.queryByRole('menu')).toBeNull()
    expect(unsubscribe).toHaveBeenCalledTimes(4)
  } finally { dispose() }
})

it('searches size labels and descriptions, preserves local preview and never indexes the username', () => {
  const tab = createSettingsGeneralTab()
  const view = settingsView()
  expect(tabRows(tab, view, 'private-name')).toEqual([])
  const result = render(createElement(Fragment, null, tabRows(tab, view, '字号')))
  const page = within(result.container)
  expect(page.getAllByRole('heading').map(el => el.textContent)).toEqual(['通用 · 基础设置', '通用 · 分区字号'])
  expect(page.getByText('界面字号')).toBeTruthy()
  expect(page.queryByText('页面缩放')).toBeNull()
  const slider = page.getByRole('slider', { name: '输入框字号' })
  fireEvent.input(slider, { target: { value: '19' } })
  result.rerender(createElement(Fragment, null, tabRows(tab, view, '输入框字号')))
  expect(page.getByRole('slider')).toBe(slider)
  expect(page.getByText('19 px')).toBeTruthy()
  result.rerender(createElement(Fragment, null, tabRows(tab, view, '欢迎语')))
  expect(page.getByRole('textbox', { name: '用户名' })).toBeTruthy()
  expect(view.write).not.toHaveBeenCalled()
})

it('shows matching resident content and puts feedback directly after its field without remounting', () => {
  const tab = createSettingsGeneralTab()
  const view = settingsView()
  const basic = createElement('button', null, '主题增强')
  const result = render(createElement(Fragment, null, tabRows(tab, view, '主题增强', basic)))
  const page = within(result.container)
  expect(page.getByRole('heading').textContent).toBe('通用 · 基础设置')
  expect(page.getByRole('button').textContent).toBe('主题增强')
  expect(page.queryByText('主题风格')).toBeNull()
  result.rerender(createElement(Fragment, null, tabRows(tab, view, '基础设置', basic)))
  const input = page.getByRole('textbox', { name: '用户名' })
  expect(result.container.children[1].textContent).toBe('主题增强')
  view.feedback = field => field === 'username' ? createElement('div', { role: 'alert' }, '重试') : null
  result.rerender(createElement(Fragment, null, tabRows(tab, view, '用户名')))
  expect(page.getByRole('textbox')).toBe(input)
  expect(page.getByRole('alert').previousElementSibling?.contains(input)).toBe(true)
  expect(tabRows(tab, view, '重试')).toEqual([])
})

it('groups the three list pages, searches embedded controls and excludes values and hidden rows', () => {
  const view = settingsView()
  view.prefs = clampPrefs({ palette: 'claude', fontCode: ['private-font'] })
  const appearance = createSettingsAppearanceTab()
  const sidebar = createSettingsSidebarTab()
  const motion = createSettingsMotionTab()
  setFeatureRegistry([{ ...status, copy: statusCopy, chunk: status.id }])
  const result = render(createElement(Fragment, null, tabRows(sidebar, view, '   ')))
  const page = within(result.container)
  expect(page.getByRole('heading').textContent).toBe('布局与功能')
  expect(page.getAllByRole('button').map(el => el.textContent)).toEqual(['宽松', '紧凑'])
  result.rerender(createElement(Fragment, null, tabRows(motion, view, '标记位置')))
  expect(page.getByRole('heading').textContent).toBe('动效 · 动画与交互')
  expect(page.getByText('进行中对话的动效')).toBeTruthy()
  expect(page.getByRole('group', { name: '标记位置' })).toBeTruthy()
  expect(page.queryByText('悬停展开弹层')).toBeNull()
  result.rerender(createElement(Fragment, null, tabRows(appearance, view, '代码字体')))
  expect(page.getByRole('heading').textContent).toBe('外观 · 字体与显示')
  expect(page.getByRole('button', { name: '代码字体: private-font' })).toBeTruthy()
  expect(tabRows(appearance, view, 'private-font')).toEqual([])
  expect(tabRows(appearance, view, '背景不透明度')).toEqual([])
  document.body.setAttribute('data-we-wallpaper', '')
  try {
    expect(tabRows(appearance, view, '背景不透明度')).not.toEqual([])
    view.prefs = clampPrefs({ palette: 'host' })
    expect(tabRows(appearance, view, '背景不透明度')).toEqual([])
    expect(tabRows(appearance, view, '颜色卡')).toEqual([])
  } finally { document.body.removeAttribute('data-we-wallpaper') }
})

it('keeps untitled preview controls with their switch and leaves disabled cards disabled', () => {
  setFeatureRegistry([{ ...send, copy: sendCopy, chunk: send.id }])
  const view = settingsView()
  view.prefs = clampPrefs({ chatSend: false })
  const result = render(createElement(Fragment, null, tabRows(createSettingsMotionTab(), view, '消息气泡动画')))
  const page = within(result.container)
  expect(page.getByRole('switch', { name: '消息气泡动画' })).toBeTruthy()
  expect(page.getByRole('button', { name: '从输入框飞上来' }).hasAttribute('disabled')).toBe(true)
})

it('filters visible subfields in custom statistics controls and attaches feedback to the owning row', () => {
  setFeatureRegistry([
    composerFeature,
    { ...stats, settingsRows: registryRows(stats.settingsRows), copy: statsCopy, chunk: stats.id },
  ])
  const tab = createSettingsComposerTab()
  const view = settingsView()
  view.prefs = clampPrefs({ statsPosition: 'off' })
  expect(tabRows(tab, view, '缓存命中率')).toEqual([])
  view.prefs = clampPrefs({ composerScope: 'hero', statsPosition: 'footer' })
  view.feedback = field => field === 'statsFooterCache' ? createElement('div', { role: 'alert' }, '重试') : null
  const result = render(createElement(Fragment, null, tabRows(tab, view, '缓存命中率')))
  const page = within(result.container)
  expect(page.getAllByRole('heading').map(el => el.textContent)).toEqual(['输入 · 输入框与模型', '输入 · 工具栏图示与统计栏'])
  expect(page.getByText('重绘输入框')).toBeTruthy()
  expect(page.getByText('仅在「重绘输入框」覆盖对话页时生效。')).toBeTruthy()
  const metric = page.getByRole('button', { name: '缓存命中率' })
  expect(metric.hasAttribute('disabled')).toBe(true)
  expect(page.getByRole('alert').previousElementSibling?.contains(metric)).toBe(true)
  result.rerender(createElement(Fragment, null, tabRows(tab, view, '占用色带')))
  expect(page.getByText('上下文占用图示')).toBeTruthy()
  expect(page.queryByRole('alert')).toBeNull()
})
