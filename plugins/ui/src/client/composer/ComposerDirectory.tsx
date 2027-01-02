/** One controlled chooser for the main directories of the available workspace environments. */
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import { IconChevronDownOutlineRegular, Tooltip } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useCallback, useState } from 'react'
import { Popover } from '../components/overlays.tsx'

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
  const [open, setOpen] = useState(false)
  const show = useCallback(() => { setOpen(true) }, [])
  const close = useCallback(() => { setOpen(false) }, [])
  const select = useCallback((id: string) => {
    close()
    const target = items.find(item => item.workspaceId === id)
    if (target && target.workspaceId !== selectedId) onPick(target.workspaceId)
  }, [close, items, onPick, selectedId])
  const selected = items.find(item => item.workspaceId === selectedId)
  if (!selected) return null
  const { path } = selected
  const name = path.split(/[\\/]+/).filter(Boolean).at(-1) ?? path
  return <Tooltip label={path} portal side="top" gap={5} maxWidth={360} delayMs={500} disabled={open}>
    <span data-olumi-folder="">
      <Popover open={open} onOpen={show} onClose={close} selectedId={selected.workspaceId}
        trigger={{
          size: 'sm', 'aria-label': `${label}: ${path}`, title: name === path ? path : undefined,
          children: <>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor"
              strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M1.5 4a1 1 0 0 1 1-1h3.3l1.8 2h5.9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z" />
            </svg>
            <span data-olumi-folder-name="">{name}</span>
            <IconChevronDownOutlineRegular size={12} />
          </>,
        }}
        items={items.map(({ workspaceId, title, path }) => ({
          id: workspaceId,
          label: <span data-olumi-folder-choice="">{path}<small>{title}</small></span>,
        }))}
        onSelect={select} />
    </span>
  </Tooltip>
}
