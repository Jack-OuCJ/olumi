/** The public entry is inert until the Loader activates its Cordis plugin. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-modules/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { hasDockBridge, installDockUnreadBadge } from './desktop/dock-unread.ts'
import { createPreferences, type PreferenceConfig } from './settings/preferences.ts'
import { bindFeature } from '../feature.ts'
import { presentation } from './theme/presentation.ts'
import { registerSettings } from './settings/index.ts'

export * from './components/index.ts'
export * from './layouts/index.ts'
export { ComposerDirectory } from './composer/index.ts'
export { registerSettingsSection, type SettingsSectionOptions } from './settings/index.ts'

/**
 * @param ctx - Lifetime of the shared UI, independent of individual feature scopes.
 * @param config - Live Host preferences, updated without remounting callers.
 */
export function apply(ctx: Context, config: PreferenceConfig): void {
  const settings = createPreferences(ctx, config)
  const external = createSnapshotStore(false)
  registerSettings(ctx, settings, external)
  ctx.inject(['modules'], scope => presentation(scope, settings, external))
  if (hasDockBridge()) {
    bindFeature(ctx, settings, () => settings.getSnapshot().dockBadge, () =>
      ctx.inject(['workspaceBrowser', 'sessions', 'workspaces', 'uiSession', 'uiSession:sessionStatus'], scope => {
        installDockUnreadBadge(scope)
      }))
  }
}
