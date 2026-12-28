/** Native unread badge, independent of the sidebar presentation. */
import type { Context } from '@deepseek-ai/cordis'
import { installDockUnreadBadge } from './dock-unread.ts'

/** The publisher follows both the Workspace filter endpoint and the reading-state service. */
export const inject = ['workspaceBrowser', 'sessions', 'workspaces', 'uiSession', 'uiSession:sessionStatus']

/** @param ctx - Owner of the Desktop subscriptions and badge lifetime. */
export function apply(ctx: Context): void {
  installDockUnreadBadge(ctx)
}
