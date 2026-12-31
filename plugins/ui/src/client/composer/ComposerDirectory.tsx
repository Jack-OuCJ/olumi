/** One controlled chooser for the main directories of the available workspace environments. */
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { IconFolderOpenRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ContextPicker } from '../components/selection.tsx'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** An occupant receives only folder labels and identities, never the workspace mutation callback. */
    'olumi.composer.directory': { kind: 'single'; scope: 'root'; owner: DirectoryData }
  }
}

/** A directory is display data, never the identity of a workspace. */
export interface DirectoryData {
  readonly label: string
  readonly items: readonly Pick<WorkspaceView, 'workspaceId' | 'title' | 'path'>[]
  readonly selectedId: WorkspaceId | undefined
}

/**
 * @param props - Visible workspaces and the owner's directory selection action.
 * @returns The current folder, or nothing while the original workspace picker is the only recovery action.
 */
export function ComposerDirectory({ label, items, selectedId, onPick }: DirectoryData & {
  onPick: (id: WorkspaceId) => void
}) {
  if (selectedId === undefined || !items.some(item => item.workspaceId === selectedId)) return null
  return <ContextPicker label={label} value={selectedId}
    options={items.map(({ workspaceId, title, path }) => ({
      value: workspaceId, label: path, description: title, icon: <IconFolderOpenRegular size={16} />,
    }))}
    onChange={id => {
      const target = items.find(item => item.workspaceId === id)
      if (target && target.workspaceId !== selectedId) onPick(target.workspaceId)
    }} />
}
