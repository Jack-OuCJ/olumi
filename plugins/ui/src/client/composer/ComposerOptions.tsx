/** Data adapter for the resident Hero. The existing picker owns draft transfer and navigation. */
import { DEFAULT_WORKSPACE_DIRECTORY, workspaceDisplayTitle } from '@deepseek-ai/dsh-api-workspace-controller/default-workspace'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-working-directory/types'
import { ComposerDirectory } from './ComposerDirectory.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'olumi.composer': 'directory' | 'defaultName' | 'defaultDirectory' | 'local' | 'environment'
  }
}

type OptionsProps = PropsRuntime<'conversation.hero.options'> & PropsLocale<'olumi.composer'>
  & PropsRenderSlots<'olumi.composer.directory'>

/**
 * @param props - The active session's host projection and localized labels.
 * @returns The environment inside the existing workspace button, never a second navigation action.
 */
export function EnvironmentMark({ useProjection, t }: PropsRuntime<'conversation.hero.workspace.mark'> & PropsLocale<'olumi.composer'>) {
  const host = useProjection('workingDirectoryHost')
  const name = host === null ? t('local') : host?.id ?? t('environment')
  return <span data-olumi-environment="" title={name}>
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
      strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="2.5" y="3" width="11" height="7.5" rx="1.4" />
      <path d="M1 10.5h14v1a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 11.5z" />
    </svg>
    <span>{name}</span>
  </span>
}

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
  const items = list.map((item) => {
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
      fallback: <ComposerDirectory {...data} onPick={workspace.onPick} />,
    })}
  </div>
}
