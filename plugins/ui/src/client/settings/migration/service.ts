/** One-way import from the Claude Style 0.23.5 settings form and its read-only overlay route. */
import type { ConfigFormSnapshot, SettingsDescribeFace } from '@deepseek-ai/dsh-client-ui-settings/client'
import { DEFAULT_PREFERENCES, FONT_PATTERN, type Preferences } from '../../../preferences.ts'
import type { PreferenceStore } from '../preferences.ts'

/** Host settings namespace registered by the external plugin. */
export const CLAUDE_ENTRY = 'ui-skin-claude-style'
/** The import and its marker must share a single Host mutation. */
export const MIGRATION_VERSION = 1

interface MigrationContext {
  get(name: 'configForms'): {
    get(id: string): { getSnapshot(): Pick<ConfigFormSnapshot<unknown>, 'status' | 'revision' | 'value'> }
    describe(): { ensure: SettingsDescribeFace['ensure']; getSnapshot(): { error: string | null } }
  } | undefined
}

const fields = ['bodyFont', 'uiFont', 'codeFont', 'mascot', 'motion', 'homeLayout', 'homeStats'] as const
type Field = typeof fields[number]
type Legacy = Record<string, unknown>
type Row = { field: Field; value: Preferences[Field]; source: 'kept' | 'default' | 'imported' | 'unsupported' }

function isRecord(value: unknown): value is Legacy {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// The legacy picker stores up to twelve normalized 64-character families, including CSS generics.
const generic = /^(?:(?:ui-)?(?:sans-serif|serif|monospace)|ui-rounded|system-ui|emoji|math|fangsong|cursive|fantasy)$/i
function firstFamily(stack: unknown): string | undefined {
  if (!Array.isArray(stack)) return
  const seen = new Set<string>()
  for (const raw of stack) {
    if (seen.size === 12) break
    if (typeof raw !== 'string') continue
    const name = raw.replace(/["']/g, '').replace(/\s+/g, ' ').trim()
    if (!name || name.length > 64 || !/^[\p{L}\p{N} ._-]+$/u.test(name)) continue
    seen.add(name.toLowerCase())
    if (!generic.test(name) && !/^(?:anthropic|claude style)\b/i.test(name) && FONT_PATTERN.test(name)) return name
  }
}

function candidates(form: Legacy) {
  const imported: Partial<Pick<Preferences, Field>> = {}
  for (const [field, stack] of [['bodyFont', form.fontProse], ['uiFont', form.fontUi], ['codeFont', form.fontCode]] as const) {
    const name = firstFamily(stack)
    if (name) imported[field] = name
  }
  if (typeof form.mascot === 'string') {
    imported.mascot = form.mascot === 'claudegirl' || form.mascot === 'knitgirl' ? form.mascot : 'off'
  }
  if (form.motion === 'reduced') imported.motion = 'off'
  if (form.motion === 'system') imported.motion = 'system'
  if (form.homeLayout === 'classic' || form.homeLayout === 'studio') {
    imported.homeLayout = form.homeLayout === 'classic' ? 'classic' : 'workbench'
    imported.homeStats = true
  }
  if (form.homeLayout === 'off') imported.homeStats = false
  return imported
}

/**
 * @param ctx - Client context; configuration is only read on an explicit preview request.
 * @param store - olumi settings mirror and revision-fenced writer.
 * @param request - Same-origin transport, replaceable for isolated previews.
 * @returns Import operations scoped to this settings section.
 */
export function createMigration(ctx: MigrationContext, store: Pick<PreferenceStore, 'readExplicit' | 'getSnapshot' | 'save'>,
  request: typeof fetch = (...args) => fetch(...args)) {
  let pending: Promise<void> | undefined
  let accepted = false
  function completed(explicit: Partial<Preferences>) {
    return accepted || (explicit.migrationVersion ?? store.getSnapshot().migrationVersion) >= MIGRATION_VERSION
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
    const { status, value: legacy, revision: oldRevision } = form.getSnapshot()
    if (status !== 'ready' || !isRecord(legacy) || oldRevision === undefined) throw new Error('Theme unavailable')
    const response = await request('dsh-claude-style/appearance-overlays', {
      method: 'GET', credentials: 'same-origin', mode: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' },
      signal: signal ?? null,
    })
    if (!response.ok) throw new Error('Appearance unavailable')
    const data: unknown = await response.json()
    if (!isRecord(data) || data.ok !== true || !isRecord(data.value)) throw new Error('Invalid appearance')
    // Overlay fields only override palettes, branding and hidden panels. They cannot override a form-owned field.
    const overlay = data.value
    const hasExcludedOverrides = ['paletteSchemeOverrides', 'paletteSchemeDeleted', 'paletteColorsOverride',
      'brandingPresetOverrides', 'brandingPresetDeleted', 'brandingPresetOverride', 'sidebarHidden'].some(key => {
      const value = overlay[key]
      return (typeof value === 'string' || Array.isArray(value)) && value.length > 0
    })
    const { values, revision } = store.readExplicit()
    if (completed(values)) return null
    const imported = candidates(legacy)
    const patch: Partial<Preferences> = { migrationVersion: MIGRATION_VERSION }
    const rows = fields.map((field): Row => {
      if (values[field] !== undefined) return { field, value: values[field], source: 'kept' }
      const value = imported[field]
      if (value === undefined) return { field, value: DEFAULT_PREFERENCES[field], source: 'default' }
      Object.assign(patch, { [field]: value })
      const unsupported = field === 'mascot' && value === 'off' && legacy.mascot !== 'off'
      return { field, value, source: unsupported ? 'unsupported' : 'imported' }
    })
    async function confirm(): Promise<'changed' | 'saved'> {
      const current = store.readExplicit()
      if (completed(current.values)) return 'saved'
      const source = form.getSnapshot()
      if (source.status !== 'ready' || source.revision !== oldRevision || current.revision !== revision || mirror.getSnapshot().error) {
        return 'changed'
      }
      pending ??= store.save(patch, revision).then(() => { accepted = true }).finally(() => { pending = undefined })
      await pending
      return 'saved'
    }
    return { rows, hasExcludedOverrides, confirm }
  }
  return { preview }
}

/** Injected operations; no external plugin dependency or installation management. */
export type Migration = ReturnType<typeof createMigration>
