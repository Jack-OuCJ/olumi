/** Project the existing Workspace inventory into independent sidebar trees. */
import { useCallback, useEffect, useMemo, useState } from 'react'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionListState, SessionSearchArchived } from '@deepseek-ai/dsh-api-session-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceBrowserProps } from '../contract/slots.ts'
import { pinOrderSource, type PinOrderSource } from '../pin-order.ts'
import { sectionOrders } from '../section-order.ts'
import { FLAT_SESSION_ORDER_KEY, TASK_FLAT_ORDER_KEY, type SessionGroupBy, type SidebarSection } from '../stores.ts'
import { sectionForWorkspace, taskDay, todayKey, type WorkspaceSection } from '../task-days.ts'
import {
  currentRowSessionId, deriveGroups, owningGroupKey, owningParentFolder, UNGROUPED_KEY,
  type ArchivedFilter, type GroupNode, type SessionOrderBy,
  pinnedSectionMembers, type SessionRowState,
} from '../tree.ts'

/**
 * Keep calendar labels current across local midnight, including short and long days.
 * @returns The local day used for both bucketing and labels.
 */
export function useCalendarDay(): number {
  const [today, setToday] = useState(Date.now)
  useEffect(() => {
    const next = new Date(today)
    next.setHours(24, 0, 0, 0)
    const timer = window.setTimeout(() => { setToday(Date.now()) }, next.getTime() - Date.now())
    return () => { window.clearTimeout(timer) }
  }, [today])
  return today
}

/**
 * Only workspaces in the same section and date can be ancestors or drag siblings.
 * @param workspaces - Full inventory, including rows hidden by the archive filter.
 * @param orderedWorkspaces - Visible rows with the Session order used for dragging.
 * @param nest - Which sections honor folder ancestry within each tree.
 * @param today - Local calendar reference in milliseconds.
 * @returns Visible drag buckets and parents, plus tree membership for the full inventory.
 */
export function workspaceTrees(
  workspaces: readonly WorkspaceView[], orderedWorkspaces: readonly WorkspaceView[],
  nest: Record<WorkspaceSection, boolean>, today: number,
): {
  buckets: Map<string, WorkspaceView[]>
  treeKey: (id: string) => string
  parents: Map<string, WorkspaceId | undefined>
} {
  const keys = new Map<string, string>([[UNGROUPED_KEY, 'recent']])
  const treeKey = (id: string) => keys.get(id) ?? 'projects'
  const folders = new Map<string, Map<string, WorkspaceId | undefined>>()
  for (const workspace of workspaces) {
    const day = taskDay(workspace, today)
    if (day !== undefined) keys.set(workspace.workspaceId, day)
    if (!nest[day === undefined ? 'projects' : 'tasks']) continue
    // Hiding an archived Workspace cannot make a shared main folder unambiguous.
    const key = day ?? 'projects'
    const ids = folders.get(key) ?? new Map<string, WorkspaceId | undefined>()
    ids.set(workspace.path, ids.has(workspace.path) ? undefined : workspace.workspaceId)
    folders.set(key, ids)
  }
  const buckets = new Map<string, WorkspaceView[]>()
  for (const workspace of orderedWorkspaces) {
    const key = treeKey(workspace.workspaceId)
    const bucket = buckets.get(key)
    if (bucket) bucket.push(workspace)
    else buckets.set(key, [workspace])
  }
  const parents = new Map<string, WorkspaceId | undefined>()
  for (const [key, bucket] of buckets) {
    const ids = folders.get(key)
    if (!ids) continue
    const paths = bucket.map(workspace => workspace.path).filter(path => ids.get(path) !== undefined)
    for (const workspace of bucket) {
      const path = owningParentFolder(workspace.path, paths)
      if (path !== undefined) parents.set(workspace.workspaceId, ids.get(path))
    }
  }
  return { buckets, treeKey, parents }
}

/**
 * Split after global pin, archive and loose membership resolution, omitting empty days.
 * @param groups - Visible groups in Host order.
 * @param treeKey - Resolve the tree for a Workspace id or the loose group.
 * @returns Sibling rows by tree and most recent calendar buckets first.
 */
export function sectionGroups(groups: readonly GroupNode[], treeKey: (id: string) => string): {
  byTree: Map<string, GroupNode[]>
  days: string[]
} {
  const byTree = new Map<string, GroupNode[]>()
  for (const group of groups) {
    const key = treeKey(group.key)
    const bucket = byTree.get(key)
    if (bucket) bucket.push(group)
    else byTree.set(key, [group])
  }
  const days = [...byTree.keys()].filter(key => key !== 'projects' && key !== 'recent')
  days.sort((a, b) => {
    if (a === 'earlier') return 1
    if (b === 'earlier') return -1
    return b.localeCompare(a)
  })
  return { byTree, days }
}

/**
 * Keep manual orders live across search, rail layout and section view changes.
 * @param section - Sidebar owner of the view preferences and manual accounts.
 * @param inputs - Full Host snapshots and the browser's viewing-store bindings.
 * @returns Ordered Workspace rows, section members and actions scoped to this section.
 */
export function useSectionView(section: WorkspaceSection, inputs: Pick<WorkspaceBrowserProps, 'useStore' | 'actions'> & {
  list: SessionListState
  workspaces: readonly WorkspaceView[]
  source: PinOrderSource
  currentBlank: SessionId | undefined
  archivedEmptyIds: ReadonlySet<WorkspaceId>
}): {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  rowState: SessionRowState
  flatKey: string
  flat: SessionId[]
  ordinary: SessionId[]
  pinned: ReadonlySet<SessionId>
  catalog: SessionListState
  orderedWorkspaces: WorkspaceView[]
  ungrouped: SessionId[]
  saveSessionOrder: (accountKey: string, order: readonly string[]) => void
  pickOrder: (mode: SessionOrderBy) => void
  pickGroup: (mode: SessionGroupBy) => void
  pickFilter: (filter: ArchivedFilter) => void
  leaveArchivedOnly: () => void
} {
  const { useStore, actions, list, workspaces, source, currentBlank, archivedEmptyIds } = inputs
  const { taskIds } = source
  const tasks = section === 'tasks'
  const groupBy = useStore(s => (tasks ? s.tasks : s)?.groupBy ?? 'workspace')
  const orderBy = useStore(s => (tasks ? s.tasks : s)?.orderBy ?? 'updated')
  const archivedFilter = useStore(s => (tasks ? s.tasks : s)?.archivedFilter ?? 'default')
  const saved = useStore(s => (tasks ? s.tasks : s)?.sessionOrderByAccount)
  const rowState = useMemo(() => ({ ...source.rowState, archivedFilter }), [source.rowState, archivedFilter])
  const flatKey = tasks ? TASK_FLAT_ORDER_KEY : FLAT_SESSION_ORDER_KEY
  const orders = useMemo(() => sectionOrders(source, section, orderBy, saved, currentBlank),
    [source, section, orderBy, saved, currentBlank])
  const orderedWorkspaces = useMemo(() => {
    const archived = tasks && archivedFilter === 'default' ? new Set(rowState.archivedSessionIds) : undefined
    return workspaces.filter((item) => {
      if (sectionForWorkspace(item) !== section) return false
      // Use Host membership before sorting, which may omit Sessions awaiting a summary.
      if (!archived) return true
      if (!item.sessionIds.length) return !archivedEmptyIds.has(item.workspaceId)
      return item.sessionIds.some(id => !archived.has(id))
    }).map(item => ({ ...item, sessionIds: orders[item.workspaceId] ?? item.sessionIds }))
  }, [workspaces, section, orders, tasks, archivedFilter, rowState.archivedSessionIds, archivedEmptyIds])
  const catalog = useMemo(() => ({ ...list, ids: list.ids.filter(id => taskIds.has(id) === tasks) }), [list, taskIds, tasks])
  const pinned = useMemo(() => pinnedSectionMembers(catalog, rowState), [catalog, rowState])
  const flat = useMemo(() => orders[flatKey] ?? [], [orders, flatKey])
  const ordinary = useMemo(() => flat.filter(id => taskIds.has(id) === tasks && !pinned.has(id)), [flat, taskIds, tasks, pinned])
  const saveSessionOrder = useCallback((accountKey: string, order: readonly string[]): void => {
    actions.setSessionOrder(accountKey, order, orders, section)
  }, [actions, orders, section])
  const pickOrder = useCallback((mode: SessionOrderBy): void => {
    actions.setOrderBy(mode, orders, section)
  }, [actions, orders, section])
  const pickGroup = useCallback((mode: SessionGroupBy): void => { actions.setGroupBy(mode, section) }, [actions, section])
  const pickFilter = useCallback((filter: ArchivedFilter): void => { actions.setArchivedFilter(filter, section) }, [actions, section])
  const leaveArchivedOnly = useCallback((): void => { pickFilter('default') }, [pickFilter])
  return useMemo(() => ({
    groupBy, orderBy, archivedFilter, rowState, flatKey, flat, ordinary, pinned, catalog, orderedWorkspaces,
    ungrouped: orders[UNGROUPED_KEY] ?? [], saveSessionOrder, pickOrder, pickGroup, pickFilter, leaveArchivedOnly,
  }), [groupBy, orderBy, archivedFilter, rowState, flatKey, flat, ordinary, pinned, catalog, orderedWorkspaces,
    orders, saveSessionOrder, pickOrder, pickGroup, pickFilter, leaveArchivedOnly])
}

/** Which archived Sessions the Host search returns under each sidebar archived filter. */
const ARCHIVED_SEARCH: Record<ArchivedFilter, SessionSearchArchived> = { default: 'exclude', show: 'include', only: 'only' }

/**
 * Resolve both archive filters against one Host search and one global pin order.
 * @param input - Session and Workspace snapshots and the sidebar's view preferences.
 * @returns Section views, pinned rows, animation identity and search filters.
 */
export function useSidebarViews(input: Pick<WorkspaceBrowserProps, 'useStore' | 'actions'> & PinOrderSource['rowState'] & {
  list: SessionListState
  workspaces: readonly WorkspaceView[]
}): {
  views: Record<WorkspaceSection, ReturnType<typeof useSectionView>>
  pinnedIds: Set<SessionId>
  pinnedRowIds: SessionId[]
  pinnedState: SessionRowState
  animationResetKey: string
  searchFilter: (id: SessionId) => ArchivedFilter
  archivedSearch: SessionSearchArchived
} {
  const { list, workspaces, pinnedSessionIds, archivedSessionIds, useStore, actions } = input
  const currentRowId = currentRowSessionId(list)
  const currentBlank = currentRowId !== undefined && list.byId[currentRowId]?.blank === true ? currentRowId : undefined
  const source = useMemo(() => pinOrderSource(workspaces, list, { pinnedSessionIds, archivedSessionIds }),
    [workspaces, list, pinnedSessionIds, archivedSessionIds])
  const archivedEmptyTasks = useStore(s => s.archivedEmptyTasks)
  const archivedEmptyIds = useMemo(() => new Set(archivedEmptyTasks), [archivedEmptyTasks])
  const inputs = { list, workspaces, source, useStore, actions, currentBlank, archivedEmptyIds }
  const projects = useSectionView('projects', inputs)
  const tasks = useSectionView('tasks', inputs)
  const views = { projects, tasks }
  const searchFilter = useCallback((id: SessionId) => source.taskIds.has(id) ? tasks.archivedFilter : projects.archivedFilter,
    [source.taskIds, tasks.archivedFilter, projects.archivedFilter])
  const pinnedIds = useMemo(() => new Set([...projects.pinned, ...tasks.pinned]), [projects.pinned, tasks.pinned])
  const pinnedRowIds = useMemo(() => projects.flat.filter(id => pinnedIds.has(id)), [projects.flat, pinnedIds])
  const pinnedState = useMemo<SessionRowState>(() => ({ ...source.rowState, archivedFilter: 'default' }), [source.rowState])
  // Settle transfers between sections immediately rather than leaving an exit copy in the old one.
  const animationResetKey = JSON.stringify([projects.groupBy, projects.orderBy, projects.archivedFilter,
    tasks.groupBy, tasks.orderBy, tasks.archivedFilter, [...pinnedIds].sort()])
  // One stream spans both sections. Only a shared filter can exclude hits before ranking.
  const archivedSearch = projects.archivedFilter === tasks.archivedFilter ? ARCHIVED_SEARCH[projects.archivedFilter] : 'include'
  return { views, pinnedIds, pinnedRowIds, pinnedState, animationResetKey, searchFilter, archivedSearch }
}

/**
 * Filtered hits count toward the Host exclusion list but cannot fill a visible page.
 * @param hasMore - Whether the Host has another page.
 * @param visibleContentCount - Distinct eligible content hits across fetched pages.
 * @param limit - Current display limit.
 * @returns Whether showing more requires another Host request.
 */
export function needsSearchPage(hasMore: boolean, visibleContentCount: number, limit: number): boolean {
  return hasMore && visibleContentCount <= limit
}

/**
 * Keep running indicators visible on folded ancestors.
 * @param groups - Groups in one section or calendar tree.
 * @param parents - Workspace ancestry within each tree.
 * @returns Groups with a running member or descendant.
 */
export function runningGroupKeys(
  groups: readonly GroupNode[], parents: ReadonlyMap<string, WorkspaceId | undefined>,
): ReadonlySet<string> {
  const running = new Set<string>()
  for (const group of groups) {
    if (!group.running) continue
    for (let key: string | undefined = group.key; key !== undefined; key = parents.get(key)) running.add(key)
  }
  return running
}

/**
 * Route a search reveal to its section and persist expansion of the target section and day.
 * @param input - Visible views, Workspace inventory, expansion state and pending reveal.
 * @returns Grouped rows, drag buckets and expansion controls for this render.
 */
export function useSidebarTrees(input: Pick<WorkspaceBrowserProps, 'useSessionStatus' | 'actions' | 'useStore'> & {
  views: ReturnType<typeof useSidebarViews>['views']
  workspaces: readonly WorkspaceView[]
  browsing: boolean
  workspaceReady: boolean
  revealPinned: boolean
  revealSessionId: SessionId | undefined
  setRevealSessionId: (update: (current: SessionId | undefined) => SessionId | undefined) => void
}): Pick<ReturnType<typeof workspaceTrees>, 'buckets' | 'parents'> & ReturnType<typeof sectionGroups> & {
  today: number
  groupExpansion: Record<string, boolean>
  revealGroup: string | undefined
  revealTree: string | undefined
  acknowledgeSessionReveal: (sessionId: SessionId) => void
  dayExpanded: (day: string) => boolean
  sectionState: (section: SidebarSection) => { flat: boolean; expanded: boolean; toggle: () => void }
} {
  const { views, workspaces, browsing, workspaceReady, revealPinned, revealSessionId, setRevealSessionId,
    useSessionStatus, actions, useStore } = input
  const { projects, tasks } = views
  const groupExpansion = useStore(s => s.groupExpansion)
  const today = useCalendarDay()
  const expansion = useStore(s => s.sectionExpansion)
  const statuses = useSessionStatus(s => s)
  const orderedWorkspaces = useMemo(() => [...projects.orderedWorkspaces, ...tasks.orderedWorkspaces],
    [projects.orderedWorkspaces, tasks.orderedWorkspaces])
  const { buckets, treeKey, parents } = useMemo(
    () => workspaceTrees(workspaces, orderedWorkspaces, {
      projects: projects.groupBy === 'workspace-tree', tasks: tasks.groupBy === 'workspace-tree',
    }, today), [workspaces, orderedWorkspaces, projects.groupBy, tasks.groupBy, today],
  )
  const { byTree, days } = useMemo(() => {
    const ancestors = new Set(parents.values())
    const expandedGroups = orderedWorkspaces.filter(({ workspaceId }) => groupExpansion[workspaceId] ?? ancestors.has(workspaceId))
      .map(workspace => workspace.workspaceId as string)
    expandedGroups.push(UNGROUPED_KEY)
    const groups = [projects, tasks].flatMap((view) => {
      if (!browsing || view.groupBy === 'flat') return []
      return deriveGroups(view.catalog, view.orderedWorkspaces, view.rowState, statuses, {
        expandedGroups, ungroupedOrder: view.ungrouped,
      })
    })
    return sectionGroups(groups, treeKey)
  }, [browsing, orderedWorkspaces, projects, tasks, statuses, groupExpansion, treeKey, parents])
  const revealGroup = browsing && !revealPinned && revealSessionId !== undefined && workspaceReady
    ? owningGroupKey(workspaces, revealSessionId) : undefined
  const revealTree = revealGroup === undefined ? undefined : treeKey(revealGroup)
  const treeSection = revealTree === undefined || revealTree === 'projects' || revealTree === 'recent' ? revealTree : 'tasks'
  const revealSection = revealPinned ? 'pinned' : treeSection
  const acknowledgeSessionReveal = useCallback((sessionId: SessionId): void => {
    if (revealSection && revealSection !== 'recent') {
      actions.setSectionExpanded(revealSection, true)
      if (revealSection === 'tasks' && tasks.groupBy !== 'flat' && revealTree) actions.setSectionExpanded(revealTree, true)
    }
    setRevealSessionId(current => current === sessionId ? undefined : current)
  }, [actions, revealSection, revealTree, tasks.groupBy, setRevealSessionId])
  const dayExpanded = (day: string) => revealTree === day || (expansion?.[day] ?? day === todayKey(today))
  const sectionState = (section: SidebarSection) => {
    const recent = section === 'recent'
    const flat = (section === 'projects' || section === 'tasks') && views[section].groupBy === 'flat'
    const expanded = flat || section === revealSection
      || (recent ? groupExpansion[UNGROUPED_KEY] ?? false : expansion?.[section] ?? true)
    const toggle = () => {
      if (recent) actions.setGroupExpanded(UNGROUPED_KEY, !expanded)
      else actions.setSectionExpanded(section, !expanded)
    }
    return { flat, expanded, toggle }
  }
  return { today, buckets, parents, byTree, days, groupExpansion, revealGroup, revealTree,
    acknowledgeSessionReveal, dayExpanded, sectionState }
}
