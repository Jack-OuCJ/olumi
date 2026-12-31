/** Data adapter for the resident Hero. The existing picker owns draft transfer and navigation. */
import { DEFAULT_WORKSPACE_DIRECTORY, workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import { ComposerDirectory } from './ComposerDirectory.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'olumi.composer': 'directory' | 'defaultName' | 'defaultDirectory'
  }
}

type OptionsProps = PropsRuntime<'conversation.hero.options'> & PropsLocale<'olumi.composer'>
  & PropsRenderSlots<'olumi.composer.directory'>

/**
 * @param props - The main Hero's selection and the current Session's read-only directory projections.
 * @returns Folder choices inside the existing context row, without changing the resident input.
 */
export function ComposerOptions({ workspace, sessionId, useProjection, useWorkspaces, renderSlot, t }: OptionsProps) {
  const list = useWorkspaces(snapshot => snapshot.items)
  const remote = useProjection('workingDirectoryHost')
  const cwd = useProjection('workingDirectory')
  if (!workspace) return null
  const selected = list.find(item => item.workspaceId === workspace.selectedId)
  if (!selected) return null
  const items = list.map(item => {
    const current = item.sessionIds.includes(sessionId)
    let path = current ? cwd ?? item.path : item.path
    if (item.title === DEFAULT_WORKSPACE_DIRECTORY) path = t('defaultDirectory')
    // A pending pick can already have a label while the editor still belongs to the old Session.
    if (current && remote) path = `${remote.id}:${remote.cwd}`
    return { workspaceId: item.workspaceId, title: workspaceDisplayTitle(item.title, t('defaultName')), path }
  })
  const data = { label: t('directory'), items, selectedId: workspace.selectedId }
  return <div data-olumi-directory="">
    {renderSlot('olumi.composer.directory', data, {
      fallback: <span data-olumi-default-folder={!remote && (!cwd || cwd === selected.path) ? '' : undefined}>
        <ComposerDirectory {...data} onPick={workspace.onPick} />
      </span>,
    })}
  </div>
}
