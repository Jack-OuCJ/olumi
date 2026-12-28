/** Workspace sections and calendar archive actions for the existing sidebar. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-api-remote-access/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import { createSections } from './rows/sections.ts'
import { TaskDayArchive } from './rows/TaskDayArchive.tsx'
import { registerTaskDayMenu } from './task-day-menu.ts'
import { registerReceipts } from './receipts.ts'
import { sectionCopy } from './section-locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap { olumiWorkspace: keyof typeof sectionCopy.zh }
}

/** The browser retains its own lifetime and all row extension positions. */
export const inject = ['workspaceBrowser', 'uiWorkspace', 'workspaces', 'locale', 'slots', 'contextMenus', 'remoteAccess']

/**
 * Install one projection, menu and confirmation for this client.
 * @param ctx - Owner of all subscriptions and registrations.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('olumiWorkspace', sectionCopy), 'workspace: section dictionaries')
  registerReceipts(ctx)
  const sectionForWorkspace = ctx.uiWorkspace.sectionForWorkspace.bind(ctx.uiWorkspace)
  const confirmation = registerTaskDayMenu(ctx, ctx.workspaces, ctx.workspaceBrowser, sectionForWorkspace)
  ctx.slots.inject('sidebar.workspaces.dialog', () => ctx.slots.register({
    name: 'sidebar.workspaces.dialog', id: 'workspace.archiveTaskDay', locale: 'olumiWorkspace', inject: () => confirmation,
  }, TaskDayArchive))
  const sections = createSections(ctx.locale.bind('olumiWorkspace'), sectionForWorkspace)
  ctx.effect(() => ctx.workspaceBrowser.register(sections), 'workspace: section projection')
}
