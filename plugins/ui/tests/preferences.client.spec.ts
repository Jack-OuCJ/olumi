/** Live settings shared by the Host and each browser activation. */
import { expect, it, vi } from 'vitest'
import { SyncedConfigEntry } from '@deepseek-ai/dsh-client-modules/src/client/synced-config.ts'
import type { ConfigForm, ConfigFormSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import { DEFAULT_PREFERENCES, type Preferences } from '../src/preferences.ts'
import { createPreferences, type PreferenceConfig } from '../src/client/settings/preferences.ts'

it('reads live fields without opening Settings and keeps the snapshot stable between edits', () => {
  const entry = new SyncedConfigEntry({ dockBadge: false })
  const get = vi.fn(() => undefined)
  const preferences = createPreferences({ get }, entry.activate() as PreferenceConfig)
  const first = preferences.getSnapshot()
  expect(first).toMatchObject({ themeEnabled: true, dockBadge: false, mascot: 'knitgirl' })
  expect(preferences.getSnapshot()).toBe(first)
  entry.update({ uiFont: 'Example', homeStats: false })
  expect(preferences.getSnapshot()).toMatchObject({ dockBadge: true, uiFont: 'Example', homeStats: false })
  expect(first.dockBadge).toBe(false)
  expect(get).not.toHaveBeenCalled()
})

it('notifies each live subscriber once per multi-field edit, including previously absent fields', () => {
  const entry = new SyncedConfigEntry({})
  const preferences = createPreferences({ get: () => undefined }, entry.activate() as PreferenceConfig)
  const one = vi.fn(preferences.getSnapshot)
  const two = vi.fn(preferences.getSnapshot)
  const stop = preferences.subscribe(one)
  const stopTwo = preferences.subscribe(two)
  entry.update({ themeEnabled: false, dockBadge: false, motion: 'off' })
  expect(one).toHaveBeenCalledTimes(1)
  expect(one).toHaveReturnedWith(preferences.getSnapshot())
  expect(two).toHaveBeenCalledTimes(1)
  stop()
  entry.update({})
  expect(one).toHaveBeenCalledTimes(1)
  expect(two).toHaveBeenCalledTimes(2)
  stopTwo()
})

function editor() {
  const snapshot: ConfigFormSnapshot<Preferences> = {
    status: 'ready', writable: true, revision: 3,
    base: { dockBadge: false },
    user: { themeEnabled: true, bodyFont: { __jsExpr: 'font' }, mascot: 'off' },
    value: { ...DEFAULT_PREFERENCES, dockBadge: false, bodyFont: 'Example', mascot: 'off' },
  }
  const mutate = vi.fn<ConfigForm<Preferences>['mutate']>().mockResolvedValue(true)
  const forms = {
    get: vi.fn((_name: string) => ({ getSnapshot: () => snapshot, mutate })),
    describe: () => ({ ensure: async () => {} }),
  }
  const entry = new SyncedConfigEntry({ ...snapshot.value })
  const preferences = createPreferences({ get: () => forms }, entry.activate() as PreferenceConfig)
  return { preferences, snapshot, mutate, forms, entry }
}

it('previews only explicit fields, including a saved default, resolved at one revision', () => {
  const { preferences, snapshot, mutate } = editor()
  const { values, revision } = preferences.readExplicit()
  expect(revision).toBe(3)
  expect(values).toEqual({ themeEnabled: true, bodyFont: 'Example', mascot: 'off' })
  expect(snapshot.user).toEqual({ themeEnabled: true, bodyFont: { __jsExpr: 'font' }, mascot: 'off' })
  expect(mutate).not.toHaveBeenCalled()
  snapshot.status = 'unavailable'
  expect(() => preferences.readExplicit()).toThrow()
})

it('sends only the selected fields and version in one revision-fenced Host mutation', async () => {
  const { preferences, forms, mutate, entry } = editor()
  const before = preferences.getSnapshot()
  const patch = { codeFont: 'Example Mono', migrationVersion: 1 }
  const saved = preferences.save(patch, 3)
  patch.codeFont = 'Another choice'
  await saved
  expect(forms.get).toHaveBeenCalledWith('olumi-ui')
  expect(mutate).toHaveBeenCalledTimes(1)
  expect(mutate).toHaveBeenCalledWith([
    { op: 'set', path: ['codeFont'], value: 'Example Mono' },
    { op: 'set', path: ['migrationVersion'], value: 1 },
  ], 3)
  expect(preferences.getSnapshot()).toBe(before)
  entry.update({ codeFont: 'Later choice', migrationVersion: 1 })
  expect(preferences.getSnapshot().codeFont).toBe('Later choice')
})

it('reports refusals and transport errors without reverting concurrent changes or resending defaults', async () => {
  const { preferences, entry, mutate, snapshot } = editor()
  const pending = Promise.withResolvers<boolean>()
  mutate.mockReturnValueOnce(pending.promise).mockRejectedValueOnce(new Error('offline'))
  const first = preferences.save({ homeStats: false })
  entry.update({ dockBadge: false, codeFont: 'Fresh' })
  pending.resolve(false)
  await expect(first).rejects.toThrow()
  await expect(preferences.save({ homeStats: false })).rejects.toThrow('offline')
  expect(preferences.getSnapshot()).toMatchObject({ dockBadge: false, codeFont: 'Fresh', homeStats: true })
  await preferences.save({ homeStats: false })
  expect(mutate).toHaveBeenLastCalledWith([{ op: 'set', path: ['homeStats'], value: false }], undefined)
  snapshot.writable = false
  await expect(preferences.save({ codeFont: 'Other' })).rejects.toThrow()
  expect(mutate).toHaveBeenCalledTimes(3)
})

it('refuses unrecognized paths and stale, repeated or unfenced migration confirmations', async () => {
  const { preferences, mutate, snapshot } = editor()
  snapshot.value = { ...DEFAULT_PREFERENCES, migrationVersion: 2 }
  const retired = { homeStats: false, path: '/tmp/avatar' }
  await expect(preferences.save(retired)).rejects.toThrow()
  await expect(preferences.save({ migrationVersion: 3 })).rejects.toThrow()
  await expect(preferences.save({ migrationVersion: 3 }, 2)).rejects.toThrow()
  for (const migrationVersion of [1, 2]) {
    await expect(preferences.save({ themeEnabled: false, migrationVersion }, 3)).rejects.toThrow()
  }
  expect(mutate).not.toHaveBeenCalled()
})
