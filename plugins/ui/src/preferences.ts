/** Settings shared by the Host schema and browser activation. */
import type { Volatile } from '@deepseek-ai/cordis'

/** One local family name, never a URL, file path or CSS declaration. */
export const FONT_PATTERN = /^(?:|(?=.*[\p{L}\p{N}])[\p{L}\p{M}\p{N} ._+&-]+)$/u
/** Maximum length accepted by the settings form and Host. */
export const FONT_MAX_LENGTH = 256

/** Effective values. An empty font name selects the Host's font stack. */
export interface Preferences {
  themeEnabled: boolean
  dockBadge: boolean
  homeStats: boolean
  homeLayout: 'classic' | 'workbench' | 'off'
  presentationPaused: boolean
  motion: 'system' | 'off' | 'full'
  mascot: 'off' | 'claudegirl' | 'knitgirl'
  bodyFont: string
  uiFont: string
  codeFont: string
  migrationVersion: number
}

/** Each field updates in place, without replacing the plugin or its consumers. */
type HostFields = Omit<Preferences, 'motion' | 'homeLayout'> & {
  motion: Preferences['motion'] | 'reduced'
  homeLayout: Preferences['homeLayout'] | 'studio'
}
export type LivePreferences = { [K in keyof HostFields]: Volatile<HostFields[K]> }

/** Fallbacks for omitted fields, never a patch to write to the profile. */
export const DEFAULT_PREFERENCES: Readonly<Preferences> = Object.freeze({
  themeEnabled: true,
  dockBadge: true,
  homeStats: true,
  homeLayout: 'workbench',
  presentationPaused: false,
  motion: 'system',
  mascot: 'knitgirl',
  bodyFont: '',
  uiFont: '',
  codeFont: 'Maple Mono',
  migrationVersion: 0,
})
