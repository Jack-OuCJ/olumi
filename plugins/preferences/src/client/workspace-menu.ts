/** Direct workspace launches share the native opener but never select a new default. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { MenuContribution } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type {} from '@deepseek-ai/dsh-client-ui-open-in-app/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'

/**
 * Offer VS Code after the native file manager when the Host lists the stable editor.
 * @param ctx - Shared directory openers and their localized labels.
 * @returns The independent workspace menu contribution.
 */
export function workspaceMenu(ctx: Context): MenuContribution<'workspace'> {
  const directories = ctx.directoryOpeners
  const t = ctx.locale.bind('open-in-app')
  return {
    id: 'olumi-preferences.workspace', target: 'workspace', order: 201,
    observe: () => [directories.apps, directories.operation, ctx.locale],
    resolve: ({ path }) => {
      if (!directories.apps.getSnapshot()?.includes('vscode')) return []
      return [{
        id: 'vscode', icon: { key: 'open-in-app.application', src: directories.iconUrl('vscode') },
        label: t('open.title', { app: t('app.vscode') }), disabled: directories.operation.getSnapshot().phase === 'busy',
        failureLabel: t('path.openError'), run: () => directories.open('vscode', path),
      }]
    },
  }
}
