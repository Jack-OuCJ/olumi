import { expect, it, vi } from 'vitest'
import { SyncedConfigEntry } from '@deepseek-ai/dsh-client-modules/src/client/synced-config.ts'
import { createPreferences, type PreferenceConfig } from '../src/client/settings/preferences.ts'
import { clampPrefs, nativePatch, presentationPrefs, visualPrefs } from '#olumi-ui/preferences'

it('validates task card settings independently of the chat font and theme', () => {
  const defaults = { taskCardMode: 'summary', taskCardFontSize: '13', taskCardAutoCollapse: true }
  expect(presentationPrefs({})).toMatchObject(defaults)
  for (const size of ['11', '19', '13.5', 15]) {
    expect(presentationPrefs({ taskCardMode: 'other', taskCardFontSize: size, taskCardAutoCollapse: 'false' })).toMatchObject(defaults)
  }
  for (const size of ['12', '13', '14', '15', '16', '17', '18'] as const) {
    const patch = { taskCardMode: 'expanded', taskCardFontSize: size, taskCardAutoCollapse: false } as const
    expect(nativePatch(patch)).toEqual(patch)
    expect(visualPrefs(presentationPrefs({ ...patch, chatFontSize: '20' }), false)).toMatchObject({ ...patch, chatFontSize: '20' })
  }
})

it('observes advanced settings in the public picker without echoing them back to the Host', () => {
  const entry = new SyncedConfigEntry({ homeLayout: 'studio', motion: 'reduced' })
  const get = vi.fn(() => undefined)
  const preferences = createPreferences({ get }, entry.activate() as PreferenceConfig)
  const listener = vi.fn(preferences.getSnapshot)
  const unsubscribe = preferences.subscribe(listener)
  expect(preferences.getSnapshot()).toMatchObject({ homeLayout: 'workbench', motion: 'off' })
  entry.update({ homeLayout: 'workbench', motion: 'off' })
  expect(listener).not.toHaveBeenCalled()
  entry.update({ homeLayout: 'off', motion: 'full', uiFont: 'Inter', fontUi: ['system-ui'] })
  expect(listener).toHaveBeenCalledTimes(1)
  expect(preferences.getSnapshot()).toMatchObject({ homeLayout: 'off', motion: 'full', uiFont: 'Inter' })
  unsubscribe()
  expect(get).not.toHaveBeenCalled()
})

it('yields only colours and typography while the theme is disabled', () => {
  const stored = { homeStats: true, mascot: 'knitgirl', bodyFont: 'Inter', fontProse: ['Noto Sans'], codeFont: 'Maple Mono' }
  const editable = presentationPrefs({ ...stored, themeEnabled: false })
  expect(visualPrefs(editable, false)).toMatchObject({
    homeStats: true, mascot: 'knitgirl', palette: 'host', typeface: 'host', fontProse: [], fontCode: [],
  })
  const patch = nativePatch({ fontProse: [...(editable.fontProse as string[]), 'Source Han Serif'] })
  expect(patch).toEqual({ bodyFont: 'Inter', fontProse: ['Noto Sans', 'Source Han Serif'] })
  const restored = presentationPrefs({ ...stored, ...patch, themeEnabled: true })
  expect(visualPrefs(restored, true)).toMatchObject({
    fontProse: ['Inter', 'Noto Sans', 'Source Han Serif'], fontCode: ['Maple Mono'],
  })
})

it('keeps the public fields and the three ordered font stacks in sync in both directions', () => {
  const advanced = presentationPrefs({
    homeLayout: 'workbench', motion: 'off', homeStats: false, username: 'Alex',
    bodyFont: '宋体', uiFont: 'M+ 1m', codeFont: 'Maple Mono', fontCode: ['Consolas'],
  })
  expect(advanced).toMatchObject({
    homeLayout: 'studio', motion: 'reduced', homeStats: false, username: 'Alex',
    fontProse: ['宋体'], fontUi: ['M+ 1m'], fontCode: ['Maple Mono', 'Consolas'],
  })
  const patch = nativePatch({
    homeLayout: 'studio', motion: 'reduced', fontCode: ['Consolas', 'Maple Mono'], fontUi: [], mascot: 'off',
  })
  expect(patch).toEqual({
    homeLayout: 'workbench', motion: 'off', codeFont: 'Consolas', fontCode: ['Maple Mono'], uiFont: '', fontUi: [], mascot: 'off',
  })
  expect(presentationPrefs({ ...patch, motion: 'full', homeLayout: 'off' })).toMatchObject({
    motion: 'full', homeLayout: 'off', fontCode: ['Consolas', 'Maple Mono'], fontUi: [],
  })
  expect(clampPrefs({ statusDetail: 'simple', pageZoom: '1.25', statsPosition: 'rail', autoPopover: false }))
    .toMatchObject({ statusDetail: false, pageZoom: '125', statsPosition: 'inline', autoPopover: 'off' })
})
