/** Workspace-specific application choices and direct editor actions. */
import type { Context } from '@deepseek-ai/cordis'
import { workspaceMenu } from './workspace-menu.ts'
import { WorkspacePreferences } from './workspace-preferences.ts'

/** The native opener owns the Host launch, application icons and localized labels. */
export const inject = ['contextMenus', 'directoryOpeners', 'locale']

/**
 * Add directory overrides and the workspace command for this plugin lifetime.
 * @param ctx - Browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.directoryOpeners.registerPreferences(new WorkspacePreferences()), 'preferences: directory choices')
  ctx.effect(() => ctx.contextMenus.register(workspaceMenu(ctx)), 'preferences: workspace editor')
}
