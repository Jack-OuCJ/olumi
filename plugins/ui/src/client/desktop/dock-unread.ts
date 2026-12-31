/** Publishes the workspace's unread Session count to the macOS Desktop shell. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { DockUnreadFilters } from '@deepseek-ai/dsh-client-ui-workspace/client'

type DesktopDockGlobal = typeof globalThis & {
  readonly dshDesktop?: { readonly setDockUnreadCount?: (count: number) => void }
}

/** @returns Whether the current shell publishes native unread counts. */
export function hasDockBridge(): boolean {
  return typeof (globalThis as DesktopDockGlobal).dshDesktop?.setDockUnreadCount === 'function'
}

/**
 * Publish distinct unread Sessions eligible for the default sidebar list, regardless of its current filter or expansion.
 * Clear the badge when reading state is unavailable or the contribution unloads. No-op without the native bridge.
 * @param ctx - Workspace plugin context with the Session catalog, reading state, and Workspace list.
 * @returns The filter registry, or undefined on clients without a Dock bridge.
 */
export function installDockUnreadBadge(ctx: Context): DockUnreadFilters | undefined {
  const setDockUnreadCount = (globalThis as DesktopDockGlobal).dshDesktop?.setDockUnreadCount
  if (setDockUnreadCount === undefined) return
  const status = ctx.uiSession.sessionStatus
  const { list: sessions } = ctx.sessions
  const { list: workspaces } = ctx.workspaces
  const filters: { excludes(id: SessionId): boolean; dispose(): void }[] = []
  let live = false
  let published: number | undefined
  const publish = (): void => {
    if (!live) return
    const catalog = sessions.getSnapshot()
    const workspace = workspaces.getSnapshot()
    let count = 0
    if (status.readingReady.getSnapshot() && catalog.phase === 'ready' && workspace.phase === 'ready') {
      const archived = new Set(workspace.archivedSessionIds)
      for (const [id, state] of status.getSnapshot()) {
        if (!state.completionUnread) continue
        const session = catalog.byId[id]
        if (!session || session.blank || session.origin === 'subagent' || session.origin === 'side' || archived.has(id)) continue
        if (!filters.some(filter => filter.excludes(id))) count++
      }
    }
    if (published === count) return
    setDockUnreadCount(count)
    published = count
  }
  const registry: DockUnreadFilters = {
    register(filter) {
      let active = false
      const unsubscribe = filter.subscribe(() => { if (active) publish() })
      const entry = {
        excludes(id: SessionId) {
          try { return filter.excludes(id) } catch (error) {
            console.warn('Dock unread filter failed; ignoring its exclusion for this Session:', error)
            return false
          }
        },
        dispose() {
          active = false
          try { unsubscribe() } catch (error) {
            console.warn('Dock unread filter detached but unsubscribe failed:', error)
          }
        },
      }
      filters.push(entry)
      active = true
      const remove = () => {
        const index = filters.indexOf(entry)
        if (index < 0) return false
        filters.splice(index, 1)
        entry.dispose()
        return true
      }
      try { publish() } catch (error) {
        remove()
        throw error
      }
      return () => { if (remove()) publish() }
    },
  }
  ctx.effect(() => () => {
    live = false
    for (const entry of filters.splice(0)) entry.dispose()
    setDockUnreadCount(0)
  }, 'olumi-ui: release Dock contributions')
  ctx.effect(() => ctx.workspaceBrowser.attachDock(registry), 'olumi-ui: attach Dock publisher')
  for (const source of [sessions, workspaces, status, status.readingReady]) {
    ctx.effect(() => source.subscribe(publish), 'olumi-ui: Dock source')
  }
  live = true
  publish()
  return registry
}
