/** Direct workspace actions do not replace the editor chosen through a Session or the file tree. */
import type { MenuAction, MenuContribution } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import { OPEN_IN_APP_ICON_PREFIX_ROUTE } from '@deepseek-ai/dsh-host-open-in-app/shared'
import type { OpenInAppController } from './controller.ts'
import type { OpenInAppKey } from './locales.ts'
import type { OpenInAppToastSource } from './open-toast.tsx'

/**
 * Offer direct actions without changing the preferred opener.
 * @param directories - Shared availability and launch state.
 * @param t - Localized labels.
 * @param report - Feedback that survives menu dismissal.
 * @param fileManager - Current platform's localized reveal action.
 * @returns Workspace actions, resolved synchronously once the catalog is available.
 */
export function workspaceMenu(
  directories: OpenInAppController,
  t: (key: OpenInAppKey, values?: Record<string, string>) => string,
  report: OpenInAppToastSource['report'],
  fileManager: () => string,
): MenuContribution<'workspace'> {
  const actionsFor = (path: string): MenuAction[] => {
    const apps = directories.apps.getSnapshot() ?? []
    const busy = directories.operation.getSnapshot().phase === 'busy'
    const manager = apps.find(id => ['finder', 'explorer', 'filemanager'].includes(id))
    const actions: MenuAction[] = [{
      id: 'reveal', icon: { key: 'open-in-app.reveal' }, label: fileManager(), disabled: busy || manager === undefined,
      failureLabel: t('path.revealError'),
      ...manager === undefined ? {} : { run: async () => {
        const outcome = await directories.launch(manager, path)
        report(outcome.kind === 'failed' ? { kind: 'failed', failure: 'revealError' } : outcome)
      } },
    }]
    if (apps.includes('vscode')) actions.push({
      id: 'vscode', icon: { key: 'open-in-app.application', src: `${OPEN_IN_APP_ICON_PREFIX_ROUTE}/vscode` },
      label: t('open.title', { app: t('app.vscode') }), disabled: busy,
      failureLabel: t('path.openError'),
      run: async () => { report(await directories.launch('vscode', path)) },
    })
    return actions
  }
  return {
    id: 'open-in-app.workspace', target: 'workspace', order: 200,
    observe: () => [directories.operation],
    resolve: ({ path }, signal) => {
      if (directories.apps.getSnapshot() !== null) return actionsFor(path)
      return directories.load().then(() => {
        signal.throwIfAborted()
        return actionsFor(path)
      })
    },
  }
}
