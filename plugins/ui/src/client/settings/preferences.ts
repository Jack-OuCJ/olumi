/** Browser view of the Host's live olumi UI preferences. */
import type { SyncedConfig } from '@deepseek-ai/dsh-client-config/types'
import type { ConfigForm, SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import { PREFS } from '#olumi-ui/preferences'
import { DEFAULT_PREFERENCES, type LivePreferences, type Preferences } from '../../preferences.ts'

/** Supplied by Client Modules as the second argument of apply. */
export type PreferenceConfig = SyncedConfig<LivePreferences>

interface PreferenceContext {
  get(name: 'configForms'): {
    get(entryId: string): Pick<ConfigForm<Preferences>, 'getSnapshot' | 'mutate'>
    describe(): Pick<SettingsDescribeFace, 'ensure'>
  } | undefined
}

const entryId = 'olumi-ui'
const fields = Object.keys(DEFAULT_PREFERENCES) as (keyof Preferences)[]
const nativeFields = new Set([...fields, ...Object.keys(PREFS)])

/** A migration includes the public settings and any registered advanced fields. */
export type PreferencePatch = Partial<Preferences> & Record<string, string | number | boolean | string[] | undefined>

function canonical(key: string, value: unknown) {
  if (key === 'homeLayout' && value === 'studio') return 'workbench'
  if (key === 'motion' && value === 'reduced') return 'off'
  return value
}

/** Create one view per plugin activation.
 * @param ctx - Client context with optional configuration forms.
 * @param config - Live fields from the Host.
 * @returns A stable snapshot source for the current activation.
 */
export function createPreferences(ctx: PreferenceContext, config: PreferenceConfig) {
  let snapshot = DEFAULT_PREFERENCES

  function getSnapshot(): Readonly<Preferences> {
    let changed: Preferences | undefined
    for (const key of fields) {
      const value = canonical(key, config[key].get()) ?? DEFAULT_PREFERENCES[key]
      if (value === snapshot[key]) continue
      changed ??= { ...snapshot }
      Object.assign(changed, { [key]: value })
    }
    if (changed) snapshot = Object.freeze(changed)
    return snapshot
  }

  function subscribe(listener: () => void): () => void {
    // DSH installs every changed value before notifying each affected field.
    let previous: Readonly<Preferences> | undefined = getSnapshot()
    const notify = () => {
      if (previous === undefined || previous === getSnapshot()) return
      previous = snapshot
      listener()
    }
    const removers = fields.map(key => config[key].subscribe(notify))
    return () => {
      previous = undefined
      for (const remove of removers) remove()
    }
  }

  function forms() {
    const service = ctx.get('configForms')
    if (!service) throw new Error('olumi-ui: settings unavailable')
    return service
  }

  /** A preview must wait for the settings mirror, never treat a failed read as an empty profile. */
  function readExplicit(): { values: PreferencePatch; revision: number } {
    const { status, value, revision, user } = forms().get(entryId).getSnapshot()
    if (status !== 'ready' || !value || revision === undefined) throw new Error('olumi-ui: settings not ready')
    // Presence comes from the raw override; values must be resolved by the Host, never copied expressions.
    const keys = Object.keys(user ?? {}).filter(key => nativeFields.has(key))
    const resolved = Object.fromEntries(keys.map(key => [key, canonical(key, Reflect.get(value, key))]))
    return { values: resolved as PreferencePatch, revision }
  }

  /** Ordinary edits use DSH's ordered queue. Migration batches must carry the preview's revision. */
  async function save(patch: PreferencePatch, expectedRevision?: number): Promise<void> {
    const { migrationVersion } = patch
    const ops = Object.entries(patch).map(([key, value]) => {
      if (!nativeFields.has(key) || value === undefined || value === null) {
        throw new TypeError(`Invalid preference: ${key}`)
      }
      return { op: 'set' as const, path: [key], value: Array.isArray(value) ? [...value] : value }
    })
    if (!ops.length) return
    const service = forms()
    await service.describe().ensure()
    const form = service.get(entryId)
    const current = form.getSnapshot()
    if (current.status !== 'ready' || !current.value || current.revision === undefined || !current.writable) {
      throw new Error('olumi-ui: settings not writable')
    }
    if (migrationVersion !== undefined && (expectedRevision !== current.revision || migrationVersion <= current.value.migrationVersion)) {
      throw new Error('olumi-ui: stale migration preview')
    }
    if (!await form.mutate(ops, expectedRevision)) throw new Error('olumi-ui: save rejected')
  }

  return { getSnapshot, subscribe, readExplicit, save }
}

/** Preferences owned by a single browser plugin activation. */
export type PreferenceStore = ReturnType<typeof createPreferences>
