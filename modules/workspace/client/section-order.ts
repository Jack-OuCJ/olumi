/** Account ordering for the independent Projects and Tasks views. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PinOrderSource } from './pin-order.ts'
import type { SessionOrderBy } from './stores.ts'
import type { WorkspaceSection } from './task-days.ts'
import { orderByRecency, pinCurrentBlank, reconcileManualOrder } from './tree.ts'

/**
 * Derive unfiltered orders for display and for saving the selected blank before its first prompt.
 * @param source - All Workspace and Session memberships.
 * @param section - Owner of the saved orders.
 * @param orderBy - Active sorting mode.
 * @param saved - Existing positions, absent before the first manual order.
 * @param currentBlank - Selected blank, if any.
 * @returns Complete orders, including members hidden by the archive filter.
 */
export function sectionOrders(
  source: PinOrderSource, section: WorkspaceSection, orderBy: SessionOrderBy,
  saved: Readonly<Record<string, readonly string[]>> | undefined, currentBlank: SessionId | undefined,
): Record<string, SessionId[]> {
  const result: Record<string, SessionId[]> = {}
  for (const [key, ids] of Object.entries(source.members)) {
    if (source.taskAccounts.has(key) !== (section === 'tasks')) continue
    const ordered = orderBy === 'updated'
      ? orderByRecency(ids, source.summaries)
      : reconcileManualOrder(ids, saved?.[key], source.summaries, source.rowState)
    result[key] = pinCurrentBlank(ordered, currentBlank !== undefined && ids.includes(currentBlank) ? currentBlank : undefined)
  }
  return result
}
