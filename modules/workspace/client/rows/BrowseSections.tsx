/** Focus recovery for Session rows that move between sidebar sections. */
import { Component, type RefObject } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'

interface BrowseSectionsProps {
  listRef: RefObject<HTMLDivElement | null>
  pinnedIds: ReadonlySet<SessionId>
}

/** Preserve focus when a pin transfer remounts the focused row under a different tree. */
export class BrowseSectionsFocus extends Component<BrowseSectionsProps, object, HTMLElement | null> {
  override getSnapshotBeforeUpdate(previous: BrowseSectionsProps): HTMLElement | null {
    if (previous.pinnedIds === this.props.pinnedIds) return null
    const row = document.activeElement?.closest<HTMLElement>('[data-row-key^="session:"]')
    const key = row?.dataset.rowKey
    if (row === undefined || row === null || key === undefined || !this.props.listRef.current?.contains(row)) return null
    const id = key.slice('session:'.length) as SessionId
    return previous.pinnedIds.has(id) === this.props.pinnedIds.has(id) ? null : row
  }

  override componentDidUpdate(_previous: BrowseSectionsProps, _state: object, oldRow: HTMLElement | null): void {
    if (oldRow === null || oldRow.isConnected || document.activeElement !== document.body) return
    const list = this.props.listRef.current
    if (list === null) return
    const nextRow = Array.from(list.querySelectorAll<HTMLElement>('[data-row-key^="session:"]'))
      .find(row => row.dataset.rowKey === oldRow.dataset.rowKey)
    // The original Workspace may be folded or the returned row below its watermark.
    if (nextRow === undefined || nextRow.closest('[inert]')) {
      list.focus({ preventScroll: true })
      list.scrollIntoView({ block: 'nearest' })
    } else nextRow.focus()
  }

  override render(): null { return null }
}
