/** Presentation follows the running browser graph, not the list of installed packages. */
import type { Context, FiberState } from '@deepseek-ai/cordis'
import { createSnapshotStore, type SnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PreferenceStore } from '../settings/preferences.ts'
import { bindFeature } from '../../feature.ts'
import { registerComposer } from '../composer/index.ts'
import { BrandMark } from './BrandMark.tsx'
import './theme.css'
import '../sidebar/sidebar.css'
import '../chat/content.css'

/**
 * @param ctx - Live Client Modules owner.
 * @param settings - Explicit switches stay unchanged while another theme is active.
 * @param external - Shared with the settings page even while all enhancements are paused.
 */
export function presentation(ctx: Context, settings: PreferenceStore, external: SnapshotStore<boolean>): void {
  const modules = ctx.modules
  const graph = modules.entries.state
  const loader = ctx.get('loader')
  const themeId = 'dsh-claude-style'
  // Cordis const enums are type-only in browser bundles, as in ClientEntries.
  const active = 2 as FiberState.ACTIVE
  let starting = !!loader
  function syncGraph(): void {
    if (ctx.fiber.uid === null) return
    const present = modules.manifest.plugins.some(row => row.id === themeId)
    const { syncing, failures } = graph.getSnapshot()
    if (starting || syncing) {
      // A departing plugin still owns DOM until disposal settles. Pause before a new one applies.
      if (present) external.set(true)
      return
    }
    // A failed replacement may leave the preceding activation running. On initial boot,
    // failed imports are audited by the shell rather than published on the graph.
    const live = loader ? [...loader.entries()].some(row => row.options.name === themeId && row.fiber?.state === active)
      : present && !failures.some(row => row.id === themeId)
    external.set(live)
  }
  syncGraph()
  if (loader) {
    void loader.await().then(() => { starting = false; syncGraph() })
    ctx.on('internal/status', fiber => {
      if (fiber.entry?.options.name !== themeId || fiber.parent.fiber.entry === fiber.entry) return
      if (fiber.state === active) external.set(true)
      else void loader.await().then(syncGraph)
    })
  }
  // The graph changes in the same turn, after the 'syncing' notification.
  ctx.effect(() => graph.subscribe(() => queueMicrotask(syncGraph)), 'olumi-ui: observe theme ownership')
  const owner = createSnapshotStore(!!ctx.get('configForms'))
  const changes = {
    subscribe(listener: () => void) {
      const stopSettings = settings.subscribe(listener)
      const stopGraph = external.subscribe(listener)
      const stopOwner = owner.subscribe(listener)
      return () => { stopSettings(); stopGraph(); stopOwner() }
    },
  }
  const available = () => !external.getSnapshot() && !settings.getSnapshot().presentationPaused
  bindFeature(ctx, changes, available, () => ctx.plugin(scope => {
    scope.effect(() => {
      document.body.setAttribute('data-olumi-active', '')
      const media = window.matchMedia?.('(prefers-reduced-motion: reduce)')
      const refresh = () => document.body.toggleAttribute('data-olumi-still', settings.getSnapshot().motion === 'off' || !!media?.matches)
      refresh()
      const stop = settings.subscribe(refresh)
      media?.addEventListener('change', refresh)
      return () => {
        stop()
        media?.removeEventListener('change', refresh)
        document.body.removeAttribute('data-olumi-still')
        document.body.removeAttribute('data-olumi-active')
      }
    }, 'olumi-ui: activate layout')
    registerComposer(scope, settings)
    scope.inject(['configForms'], async child => {
      child.effect(() => {
        owner.set(true)
        return () => owner.set(false)
      }, 'olumi-ui: yield native contributions')
      const controller = await import('#olumi-ui/presentation')
      if (child.fiber.uid !== null && available()) controller.apply(child)
    })
  }))
  // Hosts without a settings provider use the native slot contributions. Never
  // mount these beside the full presentation's dock and character controller.
  const native = () => available() && !owner.getSnapshot()
  bindFeature(ctx, changes, () => native() && settings.getSnapshot().homeStats, () => ctx.plugin(async scope => {
    const { registerHome } = await import('../home/index.ts')
    if (scope.fiber.uid !== null && native()) registerHome(scope, settings)
  }))
  bindFeature(ctx, changes, () => native() && settings.getSnapshot().mascot !== 'off', () => ctx.plugin(async scope => {
    const { registerMascot } = await import('../mascot/native-character.ts')
    if (scope.fiber.uid !== null && native()) registerMascot(scope, settings)
  }))
  bindFeature(ctx, changes, () => available() && settings.getSnapshot().themeEnabled, () => ctx.plugin(scope => {
    scope.inject(['slots'], child => {
      child.slots.inject('conversation.hero.brand.mark', () => child.slots.register({ name: 'conversation.hero.brand.mark' }, BrandMark))
    })
    scope.effect(() => {
      const body = document.body
      const roles = ['code', 'body', 'ui'] as const
      function refresh(): void {
        const values = settings.getSnapshot()
        for (const role of roles) {
          const name = values[`${role}Font`]
          body.style.setProperty(`--olumi-${role}-font`, name ? JSON.stringify(name) : '')
        }
      }
      body.setAttribute('data-olumi-theme', '')
      refresh()
      const stop = settings.subscribe(refresh)
      return () => {
        stop()
        for (const role of roles) body.style.removeProperty(`--olumi-${role}-font`)
        body.removeAttribute('data-olumi-theme')
      }
    }, 'olumi-ui: activate theme tokens')
  }))
}
