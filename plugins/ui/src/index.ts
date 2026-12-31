/** Host configuration for the built-in olumi UI. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import { DEFAULT_PREFERENCES as defaults, FONT_MAX_LENGTH, FONT_PATTERN, type LivePreferences } from './preferences.ts'

/** Live fields projected by Client Modules and editable by Settings. */
export type Config = LivePreferences

const font = z.string().max(FONT_MAX_LENGTH).pattern(FONT_PATTERN)

/** Settings applies only declared volatile paths and validates the entire batch before committing. */
export const Config = z.object({
  themeEnabled: z.boolean().default(defaults.themeEnabled).volatile(),
  dockBadge: z.boolean().default(defaults.dockBadge).volatile(),
  homeStats: z.boolean().default(defaults.homeStats).volatile(),
  homeLayout: z.union(['classic', 'workbench']).default(defaults.homeLayout).volatile(),
  presentationPaused: z.boolean().default(false).volatile(),
  motion: z.union(['system', 'off']).default(defaults.motion).volatile(),
  mascot: z.union(['off', 'claudegirl', 'knitgirl']).default(defaults.mascot).volatile(),
  bodyFont: font.default(defaults.bodyFont).volatile(),
  uiFont: font.default(defaults.uiFont).volatile(),
  codeFont: font.default(defaults.codeFont).volatile(),
  migrationVersion: z.natural().max(Number.MAX_SAFE_INTEGER).default(defaults.migrationVersion).volatile(),
})

/** Keep the custom page independent of automatic form generation.
 * @param ctx - Host plugin context.
 */
export function apply(ctx: Context): void {
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
}
