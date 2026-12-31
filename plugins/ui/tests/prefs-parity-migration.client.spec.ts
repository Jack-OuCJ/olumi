import { expect, it, vi } from 'vitest'
import { createMigration } from '../src/client/settings/migration/service.ts'
import { DEFAULT_PREFERENCES } from '../src/preferences.ts'
import type { PreferencePatch } from '../src/client/settings/preferences.ts'

function migration(values: PreferencePatch = {}) {
  const legacy = {
    username: 'Alex', motion: 'full', homeLayout: 'off', typeface: 'system', statsFooterSpeed: true, statsFooterTtft: true,
    fontUi: ['Old UI'], fontProse: ['Primary', 'Noto Sans SC', 'serif'],
    fontCode: ['M+ 1m', 'Maple Mono'], sidebarLayout: 'compact',
    sidebarHidden: ['unrelated'], paletteColors: 'forest', chatAnimations: 'off', pageZoom: '1.25',
    themeEnabled: false, dockBadge: false, mascot: 'alien', brandName: 'ignored', soundCues: 'full',
    peakrate: true, rewindCheckpoints: true, sodium: 'on', banLocale: 'zh', systemNotifications: true,
  }
  const scheme = JSON.stringify({ id: 'night', base: 'dusk', accent: '#aabbcc' })
  const overlay = { sidebarHidden: ['plugins', 'sessions'], paletteColorsOverride: 'night', paletteSchemeOverrides: [scheme],
    username: 'Ignored', fontProse: ['Ignored'], brandingPresetOverride: 'ignored' }
  const request = vi.fn(async () => Response.json({ ok: true, value: overlay }))
  const getSnapshot = () => ({ revision: 8, status: 'ready' as const, value: legacy })
  const forms = {
    get: () => ({ getSnapshot }),
    describe: () => ({ ensure: async () => {}, getSnapshot: () => ({ error: null }) }),
  }
  const store = {
    save: vi.fn(async (_patch: PreferencePatch, _revision?: number) => {}),
    getSnapshot: () => DEFAULT_PREFERENCES,
    readExplicit: () => ({ revision: 4, values }),
  }
  return { scheme, store, request, overlay, migration: createMigration({ get: () => forms }, store, request) }
}

it('imports effective overlay values, legacy aliases and font fallbacks without replacing explicit defaults', async () => {
  const fixture = migration({ uiFont: '', statsFooterSpeed: false, typeface: 'host' })
  const plan = await fixture.migration.preview()
  expect(fixture.store.save).not.toHaveBeenCalled()
  expect(plan?.advanced).toContainEqual(['username', 'Alex'])
  expect(plan?.advanced).toContainEqual(['sidebarHidden', ['sessions']])
  await expect(plan!.confirm()).resolves.toBe('saved')
  expect(fixture.store.save).toHaveBeenCalledExactlyOnceWith({
    username: 'Alex', statsFooterTtft: true, motion: 'full', homeLayout: 'off', homeStats: false,
    codeFont: 'M+ 1m', fontCode: ['Maple Mono'], bodyFont: 'Primary', fontProse: ['Noto Sans SC', 'serif'],
    mascot: 'off', sidebarHidden: ['sessions'], sidebarLayout: 'compact', chatAnimations: false,
    pageZoom: '125', paletteColors: 'night', paletteSchemes: [fixture.scheme], migrationVersion: 1,
  }, 4)
})

it('does not overwrite new palette selections or submit a stale legacy overlay', async () => {
  const fixture = migration({ paletteColorsOverride: 'brand', sidebarHidden: [] })
  const plan = await fixture.migration.preview()
  fixture.overlay.sidebarHidden = ['new']
  await expect(plan!.confirm()).resolves.toBe('changed')
  expect(fixture.store.save).not.toHaveBeenCalled()
  const refresh = await fixture.migration.preview()
  await expect(refresh!.confirm()).resolves.toBe('saved')
  const patch = fixture.store.save.mock.calls[0]![0]
  expect(patch).not.toHaveProperty('sidebarHidden')
  expect(patch).not.toHaveProperty('paletteSchemes')
  expect(patch).not.toHaveProperty('paletteColors')
})
