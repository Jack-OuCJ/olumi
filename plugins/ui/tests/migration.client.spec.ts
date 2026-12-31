import { expect, it, vi } from 'vitest'
import { DEFAULT_PREFERENCES, type Preferences } from '../src/preferences.ts'
import { createMigration } from '../src/client/settings/migration/service.ts'

function fixture(legacy: Record<string, unknown>, explicit: Partial<Preferences> = {}) {
  const form = { status: 'ready' as const, value: legacy, revision: 4 }
  const target = { values: explicit, revision: 7 }
  const mirror = { error: null as string | null }
  const forms = {
    get: vi.fn((_id: string) => ({ getSnapshot: () => form })),
    describe: () => ({ ensure: async () => {}, getSnapshot: () => mirror }),
  }
  const store = {
    readExplicit: () => target,
    getSnapshot: () => ({ ...DEFAULT_PREFERENCES, ...target.values }),
    save: vi.fn(async (patch: Partial<Preferences>, revision?: number) => {
      if (revision !== target.revision) throw new Error('stale')
      target.values = { ...target.values, ...patch }
      target.revision++
    }),
  }
  const fetch = vi.fn(async () => Response.json({ ok: true, value: {
    paletteColorsOverride: 'dusk', sidebarHidden: ['plugins', 'old'], mascot: 'knitgirl', fontCode: ['Injected'],
    brandingPresetOverride: 'old-art',
  } }))
  const migration = createMigration({ get: () => forms }, store, fetch)
  return { migration, forms, form, fetch, mirror, target, store }
}

it('previews effective settings without writing, honoring explicit defaults and excluding unowned overlay keys', async () => {
  const { migration, forms, fetch, store } = fixture({
    mascot: 'claudegirl', motion: 'reduced', homeLayout: 'classic', fontUi: ['Other'],
    fontProse: ['url(file)', 'Anthropic Serif', ' "Local  Serif" '], fontCode: ['monospace'],
    dockBadge: true, presentationPaused: true, themeEnabled: false,
  }, { uiFont: '', homeStats: false, dockBadge: false })
  const preview = await migration.preview()
  expect(forms.get).toHaveBeenCalledWith('ui-skin-claude-style')
  expect(fetch).toHaveBeenCalledWith('dsh-claude-style/appearance-overlays', expect.objectContaining({
    method: 'GET', credentials: 'same-origin', mode: 'same-origin',
  }))
  expect(preview?.rows).toEqual([
    { field: 'bodyFont', value: 'Local Serif', source: 'imported' },
    { field: 'uiFont', value: '', source: 'kept' },
    { field: 'codeFont', value: 'Maple Mono', source: 'default' },
    { field: 'mascot', value: 'claudegirl', source: 'imported' },
    { field: 'motion', value: 'off', source: 'imported' },
    { field: 'homeLayout', value: 'classic', source: 'imported' },
    { field: 'homeStats', value: false, source: 'kept' },
  ])
  expect(preview?.hasExcludedOverrides).toBe(true)
  expect(store.save).not.toHaveBeenCalled()
})

it('commits the approved whitelist once at its original revision and never overwrites later choices', async () => {
  const { migration, store, target, fetch } = fixture({
    mascot: 'pack', motion: 'reduced', homeLayout: 'studio', fontCode: ['Maple Mono'],
    fontUi: ['Other'], dockBadge: true, presentationPaused: true, migrationVersion: 19,
  }, { uiFont: '', dockBadge: false })
  const plan = await migration.preview()
  expect(plan?.rows.find(row => row.field === 'mascot')).toEqual({ field: 'mascot', value: 'off', source: 'unsupported' })
  await Promise.all([plan!.confirm(), plan!.confirm()])
  expect(store.save.mock.calls).toEqual([[{
    mascot: 'off', motion: 'off', homeStats: true, homeLayout: 'workbench', codeFont: 'Maple Mono', migrationVersion: 1,
    paletteColors: 'dusk', sidebarHidden: ['old'],
  }, 7]])
  target.values = { ...target.values, mascot: 'knitgirl', codeFont: 'New' }
  await plan!.confirm()
  expect(await migration.preview()).toBeNull()
  expect(store.save).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(target.values).toMatchObject({ mascot: 'knitgirl', codeFont: 'New', dockBadge: false })
})

it('requires a new preview when either form changes, including after a rejected write', async () => {
  const { migration, form, target, store } = fixture({ mascot: 'off', homeLayout: 'off' })
  const plan = await migration.preview()
  store.save.mockRejectedValueOnce(new Error('offline'))
  await expect(plan!.confirm()).rejects.toThrow('offline')
  expect(target.values).toEqual({})
  form.revision++
  form.value = { mascot: 'knitgirl', homeLayout: 'off' }
  await expect(plan!.confirm()).resolves.toBe('changed')
  const newPlan = await migration.preview()
  target.revision++
  target.values = { mascot: 'claudegirl' }
  await expect(newPlan!.confirm()).resolves.toBe('changed')
  expect(store.save).toHaveBeenCalledTimes(1)
  const latest = await migration.preview()
  await latest!.confirm()
  expect(store.save.mock.calls).toEqual([
    [{ mascot: 'off', homeLayout: 'off', homeStats: false, paletteColors: 'dusk', sidebarHidden: ['old'], migrationVersion: 1 }, 7],
    [{ homeLayout: 'off', homeStats: false, paletteColors: 'dusk', sidebarHidden: ['old'], migrationVersion: 1 }, 8],
  ])
})

it('refuses stale or malformed reads and skips completed profiles after a fresh activation', async () => {
  const { migration, mirror, store, fetch } = fixture({ mascot: 'knitgirl' })
  mirror.error = 'stale mirror'
  await expect(migration.preview()).rejects.toThrow()
  expect(fetch).not.toHaveBeenCalled()
  mirror.error = null
  fetch.mockResolvedValueOnce(Response.json({ ok: true, value: [] }))
  await expect(migration.preview()).rejects.toThrow()
  expect(store.save).not.toHaveBeenCalled()
  const plan = await migration.preview()
  await plan!.confirm()
  expect(store.save).toHaveBeenCalledWith({ mascot: 'knitgirl', paletteColors: 'dusk', sidebarHidden: ['old'], migrationVersion: 1 }, 7)
  const restarted = fixture({ mascot: 'off' }, { migrationVersion: 1, mascot: 'claudegirl' })
  expect(await restarted.migration.preview()).toBeNull()
  expect(restarted.fetch).not.toHaveBeenCalled()
  expect(restarted.store.save).not.toHaveBeenCalled()
})
