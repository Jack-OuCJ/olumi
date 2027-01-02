/** Host configuration for the built-in olumi UI. */
import type { Context, FiberState } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import { agentEvents } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { bindFeature } from './feature.ts'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import { PREFS, type PrefSpec } from '#olumi-ui/preferences'
import { apply as installServices } from '#olumi-ui/host'
import { DEFAULT_PREFERENCES as defaults, FONT_MAX_LENGTH, FONT_PATTERN, type LivePreferences } from './preferences.ts'

/** Live fields projected by Client Modules and editable by Settings. */
export type Config = LivePreferences

const font = z.string().max(FONT_MAX_LENGTH).pattern(FONT_PATTERN)

function advancedField(key: string, spec: PrefSpec) {
  switch (spec.type) {
    case 'boolean': return z.boolean().default(spec.default).volatile()
    case 'choice': return z.union([...spec.values]).default(spec.default).volatile()
    case 'color': return z.string().pattern(/^(?:|#[\da-fA-F]{6})$/).default(spec.default).volatile()
    case 'text': return z.string().max(spec.max).default(spec.default).volatile()
    case 'list': {
      // File-defined palettes also accept structured records; the shared parser validates their contents.
      const item = key === 'paletteSchemes' ? z.any() : z.string().max(spec.entryMax)
      return z.array(item).max(spec.max).default([...spec.default]).volatile()
    }
  }
}

const advanced = Object.fromEntries(Object.entries(PREFS)
  .filter(([key]) => !Object.hasOwn(defaults, key))
  .map(([key, spec]) => [key, advancedField(key, spec)]))

/** Settings applies only declared volatile paths and validates the entire batch before committing. */
export const Config = z.object({
  ...advanced,
  themeEnabled: z.boolean().default(defaults.themeEnabled).volatile(),
  dockBadge: z.boolean().default(defaults.dockBadge).volatile(),
  homeStats: z.boolean().default(defaults.homeStats).volatile(),
  homeLayout: z.union(['classic', 'workbench', 'off', 'studio']).default(defaults.homeLayout).volatile(),
  presentationPaused: z.boolean().default(false).volatile(),
  motion: z.union(['system', 'off', 'reduced', 'full']).default(defaults.motion).volatile(),
  mascot: z.union(['off', 'claudegirl', 'knitgirl']).default(defaults.mascot).volatile(),
  bodyFont: font.default(defaults.bodyFont).volatile(),
  uiFont: font.default(defaults.uiFont).volatile(),
  codeFont: font.default(defaults.codeFont).volatile(),
  migrationVersion: z.natural().max(Number.MAX_SAFE_INTEGER).default(defaults.migrationVersion).volatile(),
})

/** Keep the custom page independent of automatic form generation.
 * @param ctx - Host plugin context.
 * @param config - Live settings shared with the presentation services.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['settings'], (child) => {
    child.effect(() => child.settings.configure({ auto: false }, ctx.fiber))
  })
  // The external theme may be loaded from a file URL. Match the configured
  // entry as well as the module name and wait for its previous scope to stop.
  const loader = ctx.get('loader')
  const isExternal = (row: { options: { id: string; name: string } }) =>
    row.options.id === 'ui-skin-claude-style' || row.options.name === 'dsh-claude-style'
  // The bundled Cordis module exposes FiberState only as a type.
  const busy = new Set<FiberState>([1, 2, 5])
  const available = () => !config.presentationPaused.get() && ![...loader?.entries() ?? []].some(row =>
    isExternal(row) && row.fiber && busy.has(row.fiber.state))
  bindFeature(ctx, {
    subscribe(update) {
      const stopConfig = ctx.on('loader/volatile-update', update)
      const stopGraph = ctx.on('internal/status', (fiber) => {
        if (fiber.entry && isExternal(fiber.entry)) queueMicrotask(update)
      })
      return () => { stopGraph(); stopConfig() }
    },
  }, available, () => ctx.plugin((scope) => {
    // The preset isolates compaction. Only the owning live Agent selects its backend.
    function eventsFor(id: string) {
      const agent = scope.get('agents')?.get(id as SessionId)
      return agent && agentEvents(agent.ctx, agent)
    }
    installServices(scope, config, listener => ctx.on('loader/volatile-update', listener), {
      async threshold(id, action) { return eventsFor(id)?.serial('olumi/threshold', { action }) },
      async pressure(id) { return eventsFor(id)?.serial('olumi/pressure', {}) },
    })
  }))
}
