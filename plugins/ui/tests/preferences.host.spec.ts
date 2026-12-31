import { expect, it } from 'vitest'
import * as plugin from '../src/index.ts'

function values(config: Record<string, { get(): unknown }>) {
  return Object.fromEntries(Object.entries(config).map(([key, ref]) => [key, ref.get()]))
}

it('exposes independent live defaults and preserves a disabled Dock badge', () => {
  expect(plugin).toHaveProperty('Config')
  const defaults = plugin.Config({})
  expect(values(defaults)).toMatchObject({
    themeEnabled: true, dockBadge: true, homeStats: true, motion: 'system', mascot: 'knitgirl',
    bodyFont: '', uiFont: '', codeFont: 'Maple Mono', migrationVersion: 0, presentationPaused: false, homeLayout: 'workbench',
  })
  const legacy = plugin.Config({ dockBadge: false })
  expect(legacy.dockBadge.get()).toBe(false)
  expect(legacy.themeEnabled.get()).toBe(true)
})

it('keeps the toolbar visible outside the conversation unless auto-hide is enabled', () => {
  for (const value of [undefined, true, false]) {
    const config = plugin.Config(value === undefined ? {} : { hideToolbarOutsideConversation: value })
    expect(values(config).hideToolbarOutsideConversation).toBe(value ?? false)
  }
})

it('loads the workbench and advanced settings through the same live Host fields', () => {
  const config = plugin.Config({ username: 'Alex', statsFooterSpeed: true, statsFooterTtft: true, homeStats: false })
  const fields = values(config)
  expect(fields).toMatchObject({
    username: 'Alex', statsFooterSpeed: true, statsFooterTtft: true, homeStats: false,
    homeSessionScope: 'active', composerMarkdown: false, chatDiagrams: true, sidebarHidden: [],
    mascotScope: 'all', modelPicker: true, typeface: 'host',
  })
  for (const key of ['sodium', 'banLocale', 'messageActions', 'rewindCheckpoints', 'rewindStorageLimit', 'rewindStorageDir',
    'peakrate', 'brandName', 'brandInk', 'brandingPresets', 'soundCues', 'systemNotifications', 'notificationsRetired']) {
    expect(fields).not.toHaveProperty(key)
  }
})

it('validates the entire Host candidate, including local font names and migration versions', () => {
  expect(plugin.Config({ uiFont: '思源黑体 CN', codeFont: 'M+ 1m' }).uiFont.get()).toBe('思源黑体 CN')
  for (const field of [
    { themeEnabled: 'false' }, { motion: 'always' }, { mascot: 'other' },
    { bodyFont: '/tmp/font' }, { codeFont: 'url(https://example.org)' }, { uiFont: 'a; color:red' },
    { bodyFont: 'a'.repeat(257) }, { migrationVersion: -1 }, { migrationVersion: 1.5 },
    { migrationVersion: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    expect(() => plugin.Config({ homeStats: false, ...field } as Parameters<typeof plugin.Config>[0]), JSON.stringify(field)).toThrow()
  }
})
