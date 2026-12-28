/** The public registration point outlives the optional publisher and never subscribes by itself. */
import type { SessionId } from '@deepseek-ai/dsh-session/types'

/** A synchronous exclusion rule for the native count, not the shared reading state. */
interface DockUnreadFilter {
  /**
   * @param id - An unread Session eligible for the default sidebar.
   * @returns Whether to omit it from the badge.
   */
  excludes(id: SessionId): boolean
  /**
   * @param changed - Notify after the rule's decisions change.
   * @returns Unsubscribe from changes.
   */
  subscribe(changed: () => void): () => void
}

/** A Session is excluded if any registered rule excludes it. */
export interface DockUnreadFilters {
  /**
   * A failed subscription rejects registration. A throwing rule is logged and skipped for that Session.
   * Cleanup errors are logged after detaching the rule.
   * @param filter - Observable exclusion rule owned by the contributing plugin.
   * @returns Remove the rule and refresh the badge.
   */
  register(filter: DockUnreadFilter): () => void
}

type DesktopDockGlobal = typeof globalThis & {
  readonly dshDesktop?: { readonly setDockUnreadCount?: (count: number) => void }
}

/**
 * Keep existing contributions addressable before the Desktop plugin starts and across its reloads.
 * @returns A stable registration endpoint and a reversible attachment for the publisher.
 */
export function createDockRelay() {
  const entries = new Set<{ rule: DockUnreadFilter; off: (() => void) | undefined }>()
  let target: DockUnreadFilters | undefined
  const filters: DockUnreadFilters = {
    register(rule) {
      const entry = { rule, off: target?.register(rule) }
      entries.add(entry)
      return () => { if (entries.delete(entry)) entry.off?.() }
    },
  }
  return {
    filters: (globalThis as DesktopDockGlobal).dshDesktop?.setDockUnreadCount ? filters : undefined,
    attach(publisher: DockUnreadFilters) {
      if (target) throw new Error('Dock publisher already attached')
      target = publisher
      for (const entry of entries) {
        try { entry.off = publisher.register(entry.rule) } catch (error) {
          console.warn('Dock filter could not resume:', error)
        }
      }
      return () => {
        if (target !== publisher) return
        target = undefined
        // The publisher releases its subscriptions together, without publishing intermediate counts.
        for (const entry of entries) entry.off = undefined
      }
    },
  }
}
