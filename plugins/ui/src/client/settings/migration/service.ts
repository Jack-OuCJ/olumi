/** One-way import from the Claude Style 0.23.5 settings form and its read-only overlay route. */
import type { ConfigFormSnapshot, SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import { PREFS, clampPrefs } from '#olumi-ui/preferences'
import { DEFAULT_PREFERENCES, type Preferences } from '../../../preferences.ts'
import type { PreferencePatch, PreferenceStore } from '../preferences.ts'

/** Host settings namespace registered by the external plugin. */
export const CLAUDE_ENTRY = 'ui-skin-claude-style'
/** The import and its marker must share a single Host mutation. */
export const MIGRATION_VERSION = 1

interface MigrationContext {
  get(name: 'configForms'): {
    get(id: string): { getSnapshot(): Pick<ConfigFormSnapshot<unknown>, 'status' | 'revision' | 'value'> & { user?: unknown } }
    describe(): { ensure: SettingsDescribeFace['ensure']; getSnapshot(): { error: string | null } }
  } | undefined
}

const fields = ['bodyFont', 'uiFont', 'codeFont', 'mascot', 'motion', 'homeLayout', 'homeStats'] as const
const fontFields = [['bodyFont', 'fontProse'], ['uiFont', 'fontUi'], ['codeFont', 'fontCode']] as const
const overlayFields = ['paletteSchemeOverrides', 'paletteSchemeDeleted', 'paletteColorsOverride', 'sidebarHidden'] as const
const paletteFields = ['paletteColors', 'paletteSchemes', 'paletteSchemeOverrides', 'paletteSchemeDeleted', 'paletteColorsOverride',
  'customAccent', 'customCanvasLight', 'customCanvasDark', 'customCode', 'inlineCodeColor']
type Field = typeof fields[number]
type Legacy = Record<string, unknown>
type Row = { field: Field; value: Preferences[Field]; source: 'kept' | 'default' | 'imported' | 'unsupported' }

function isRecord(value: unknown): value is Legacy {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// Keep local names and their order. The legacy plugin's bundled fonts are not available in olumi.
const generic = /^(?:(?:ui-)?(?:sans-serif|serif|monospace)|ui-rounded|system-ui|emoji|math|fangsong|cursive|fantasy)$/i
function importPlan(form: Legacy, user: unknown, overlay: Legacy, values: PreferencePatch) {
  // The overlay has no authority over the form's other fields, even when a response contains extra keys.
  const source = { ...form }
  for (const key of overlayFields) if (Object.hasOwn(overlay, key)) source[key] = overlay[key]
  const effective = clampPrefs(source)
  const imported: Partial<Pick<Preferences, Field>> = {}
  const advanced: Record<string, string | string[] | boolean> = {}
  for (const [field, list] of fontFields) {
    const stack = effective[list]
    if (!Array.isArray(stack) || values[field] !== undefined || values[list] !== undefined) continue
    const names = stack.filter(name => !/^(?:anthropic|claude style)\b/i.test(name))
    const first = names.findIndex(name => !generic.test(name))
    if (first < 0) continue
    imported[field] = names[first]!
    if (first + 1 < names.length) advanced[list] = names.slice(first + 1)
  }
  if (typeof form.mascot === 'string') {
    imported.mascot = form.mascot === 'claudegirl' || form.mascot === 'knitgirl' ? form.mascot : 'off'
  }
  if (form.motion === 'reduced' || form.motion === 'off') imported.motion = 'off'
  if (form.motion === 'system' || form.motion === 'full') imported.motion = form.motion
  if (form.homeLayout === 'classic' || form.homeLayout === 'studio' || form.homeLayout === 'off') {
    imported.homeLayout = form.homeLayout === 'studio' ? 'workbench' : form.homeLayout
    imported.homeStats = form.homeLayout !== 'off'
  }

  // Never import defaults for unrelated fields. Keep coupled records together: a legacy selection
  // must not replace the user's own palette, including an explicitly reset default selection.
  const keepPalette = paletteFields.some(key => Object.hasOwn(values, key))
  for (const [key, spec] of Object.entries(PREFS)) {
    if (Object.hasOwn(DEFAULT_PREFERENCES, key) || Object.hasOwn(values, key) || fontFields.some(([, list]) => list === key)) continue
    const value = effective[key]
    if (value === undefined) continue
    if (paletteFields.includes(key)) {
      if (keepPalette || (key !== 'paletteSchemes' && key !== 'paletteColors')) continue
    } else if (!Object.hasOwn(source, key) && key !== 'contextRampMode') continue
    if (value === spec.default || (Array.isArray(value) && !value.length)) {
      if (!Object.hasOwn(user ?? {}, key)) continue
    }
    advanced[key] = value
  }
  const patch: PreferencePatch = { ...advanced, migrationVersion: MIGRATION_VERSION }
  const rows = fields.map((field): Row => {
    if (values[field] !== undefined) return { field, value: values[field], source: 'kept' }
    const value = imported[field]
    if (value === undefined) return { field, value: DEFAULT_PREFERENCES[field], source: 'default' }
    Object.assign(patch, { [field]: value })
    const unsupported = field === 'mascot' && value === 'off' && form.mascot !== 'off'
    return { field, value, source: unsupported ? 'unsupported' : 'imported' }
  })
  const hasExcludedOverrides = ['brandingPresetOverrides', 'brandingPresetDeleted', 'brandingPresetOverride'].some(key => {
    const value = overlay[key]
    return (typeof value === 'string' || Array.isArray(value)) && value.length > 0
  })
  return { patch, rows, advanced: Object.entries(advanced), hasExcludedOverrides }
}

/**
 * @param ctx - Client context; configuration is only read on an explicit preview request.
 * @param store - olumi settings mirror and revision-fenced writer.
 * @param request - Same-origin transport, replaceable for isolated previews.
 * @returns Import operations scoped to this settings section.
 */
export function createMigration(ctx: MigrationContext, store: Pick<PreferenceStore, 'readExplicit' | 'getSnapshot' | 'save'>,
  request: typeof fetch = (...args) => fetch(...args)) {
  let pending: Promise<'saved' | 'changed'> | undefined
  let accepted = false
  function completed(explicit: Partial<Preferences>) {
    return accepted || (explicit.migrationVersion ?? store.getSnapshot().migrationVersion) >= MIGRATION_VERSION
  }

  async function readOverlay(signal?: AbortSignal) {
    const response = await request('dsh-claude-style/appearance-overlays', {
      method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      signal: signal ?? null,
    })
    if (!response.ok) throw new Error('Appearance unavailable')
    const data: unknown = await response.json()
    signal?.throwIfAborted()
    if (!isRecord(data) || data.ok !== true || !isRecord(data.value)) throw new Error('Invalid appearance')
    return data.value
  }

  async function preview(signal?: AbortSignal) {
    const forms = ctx.get('configForms')
    if (!forms) throw new Error('Settings unavailable')
    const mirror = forms.describe()
    await mirror.ensure({ refresh: true })
    signal?.throwIfAborted()
    if (mirror.getSnapshot().error) throw new Error('Settings refresh failed')
    if (completed(store.readExplicit().values)) return null
    const form = forms.get(CLAUDE_ENTRY)
    const { status, value: legacy, revision: oldRevision, user } = form.getSnapshot()
    if (status !== 'ready' || !isRecord(legacy) || oldRevision === undefined) throw new Error('Theme unavailable')
    const overlay = await readOverlay(signal)
    const { values, revision } = store.readExplicit()
    if (completed(values)) return null
    const { patch, ...plan } = importPlan(legacy, user, overlay, values)

    function changed() {
      const source = form.getSnapshot()
      return source.status !== 'ready' || source.revision !== oldRevision || store.readExplicit().revision !== revision || mirror.getSnapshot().error
    }
    async function commit(): Promise<'changed' | 'saved'> {
      if (changed()) return 'changed'
      // The legacy overlay has no revision. Re-read it before committing the exact previewed batch.
      const latest = await readOverlay(signal)
      if (changed() || overlayFields.some(key => JSON.stringify(latest[key]) !== JSON.stringify(overlay[key]))) return 'changed'
      await store.save(patch, revision)
      accepted = true
      return 'saved'
    }
    async function confirm(): Promise<'changed' | 'saved'> {
      if (completed(store.readExplicit().values)) return 'saved'
      pending ??= commit().finally(() => { pending = undefined })
      return await pending
    }
    return { ...plan, confirm }
  }
  return { preview }
}

/** Injected operations; no external plugin dependency or installation management. */
export type Migration = ReturnType<typeof createMigration>
