/** Account ordering for the independent Projects and Tasks views. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { PinOrderSource } from './pin-order.ts'
import { TASK_FLAT_ORDER_KEY, type OrderScope, type SessionOrderBy } from './stores.ts'
import { orderByRecency, pinCurrentBlank, reconcileManualOrder } from './tree.ts'

/**
 * @param source - Workspace memberships before filtering.
 * @param scope - The view whose manual positions are saved together.
 * @param key - A Workspace or list account.
 * @returns Whether this view orders the account, including hidden Sessions.
 */
export function ownsOrder(source: PinOrderSource, scope: OrderScope, key: string): boolean {
  if (scope === 'combined') return key !== TASK_FLAT_ORDER_KEY
  return source.taskAccounts.has(key) === (scope === 'tasks')
}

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
  source: PinOrderSource, section: OrderScope, orderBy: SessionOrderBy,
  saved: Readonly<Record<string, readonly string[]>> | undefined, currentBlank: SessionId | undefined,
): Record<string, SessionId[]> {
  const result: Record<string, SessionId[]> = {}
  for (const [key, ids] of Object.entries(source.members)) {
    if (!ownsOrder(source, section, key)) continue
    const ordered = orderBy === 'updated'
      ? orderByRecency(ids, source.summaries)
      : reconcileManualOrder(ids, saved?.[key], source.summaries, source.rowState)
    result[key] = pinCurrentBlank(ordered, currentBlank !== undefined && ids.includes(currentBlank) ? currentBlank : undefined)
  }
  return result
}
