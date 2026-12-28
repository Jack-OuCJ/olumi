/** A projection describes lists and actions, never row markup or a replacement sidebar. */
import type { ButtonHTMLAttributes } from 'react'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionListState, SessionSearchArchived } from '@deepseek-ai/dsh-api-session-controller/client'
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionStatusSnapshot } from '@deepseek-ai/dsh-client-ui-session-status/client'
import type { ContextMenuTarget } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { WorkspaceBrowserProps, WorkspaceViewStoreHandle, RowToast } from './contract/slots.ts'
import type { OrderScope, SessionGroupBy, SidebarSection } from './stores.ts'
import { FLAT_SESSION_ORDER_KEY, TASK_FLAT_ORDER_KEY } from './stores.ts'
import { pinOrderSource, type WorkspaceSection } from './pin-order.ts'
import { sectionOrders } from './section-order.ts'
import {
  currentRowSessionId, deriveGroups, owningGroupKey, owningParentFolder, pinnedSectionMembers, UNGROUPED_KEY,
  type ArchivedFilter, type GroupNode, type SearchArchiveFilter, type SessionRowState, type SessionOrderBy,
} from './tree.ts'

/** Shared v5 preferences and actions for one complete ordering account. */
export interface BrowseView {
  groupBy: SessionGroupBy
  orderBy: SessionOrderBy
  archivedFilter: ArchivedFilter
  rowState: SessionRowState
  flatKey: string
  flat: readonly SessionId[]
  orders: Readonly<Record<string, readonly SessionId[]>>
  saveSessionOrder: (accountKey: string, order: readonly string[]) => void
  pickOrder: (mode: SessionOrderBy) => void
  pickGroup: (mode: SessionGroupBy) => void
  pickFilter: (filter: ArchivedFilter) => void
  leaveArchivedOnly: () => void
}

/** A tree shares drag targets only with its own siblings. */
export interface BrowseTree {
  key: string
  label: string
  workspaces: readonly WorkspaceView[]
  groups: readonly GroupNode[]
  parents: ReadonlyMap<string, WorkspaceId | undefined>
  revealGroup?: string | undefined
  hideGroupHeader?: boolean
  expandLabel?: ((count: number) => string) | undefined
  disclosure?: { expanded: boolean; toggle: () => void; menu: () => ContextMenuTarget }
}

/** A section may reuse the primary picker or request a separate view-options button. */
export interface BrowseSection {
  id: SidebarSection
  label: string
  view: BrowseView
  controls?: { section: WorkspaceSection; primary: boolean; optionsLabel: string; addLabel: string }
  disclosure?: { expanded: boolean; toggle: () => void; groupKey?: string | undefined }
  flat?: { ids: readonly SessionId[]; pinned: boolean; hideWhenEmpty: boolean }
  trees?: readonly BrowseTree[]
  empty?: boolean
  revealSessionId?: SessionId | undefined
}

/** Single snapshot for deriving all visible lists and their reveal targets. */
export interface BrowseInput {
  list: SessionListState
  workspaces: readonly WorkspaceView[]
  orders: ReturnType<typeof browseOrders>
  statuses: SessionStatusSnapshot
  preferences: ReturnType<ReturnType<WorkspaceViewStoreHandle['create']>['getSnapshot']>
  actions: WorkspaceBrowserProps['actions']
  t: WorkspaceBrowserProps['t']
  browsing: boolean
  wide: boolean
  now: number
  revealSessionId: SessionId | undefined
  pinnedSessionIds: readonly SessionId[]
  archivedSessionIds: readonly SessionId[]
}

/** Independent archive filters may require a broader Host request than the local display filter. */
export interface BrowseSearch {
  searchFilter: SearchArchiveFilter
  archivedSearch: SessionSearchArchived
}

/** Rendering owns the current target; the projection only persists its enclosing folds on acknowledgement. */
export interface BrowseLayout {
  sections: readonly BrowseSection[]
  pinnedIds: ReadonlySet<SessionId>
  animationResetKey: string
  refreshAt?: number
  onRevealed?: () => void
}

/** Current pointer feedback, independent of persisted display order. */
export type SectionPreview = {
  dragging: SidebarSection
  over: { id: SidebarSection; side: 'before' | 'after' } | null
} | null

/** A gesture is local to one mounted list. */
export interface SectionGesture {
  bind: (id: SidebarSection) => Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'onPointerDown' | 'onClickCapture' | 'onContextMenu' | 'onDragStart'>
  dispose: () => void
}

/** The browser retains its store, search stream, picker, row renderers and child declarations across changes. */
export interface WorkspaceBrowsePolicy {
  /** Optional local CSS Module names; none remains on the browser when the projection detaches. */
  classes: Partial<Record<'section' | 'expanded' | 'heading' | 'actions' | 'sectionToggle' | 'groupToggle' | 'twist'
    | 'fold' | 'foldBody' | 'list' | 'overflow', string | undefined>>
  project: (input: BrowseInput, tools: typeof browseTools) => BrowseLayout
  search: (workspaces: readonly WorkspaceView[], primary: ArchivedFilter, secondary: ArchivedFilter) => BrowseSearch
  createGesture: (move: WorkspaceBrowserProps['actions']['moveSection'], preview: (value: SectionPreview) => void) => SectionGesture
  picker: (title: string, section: WorkspaceSection) => { title: string; error: (workspace: WorkspaceView) => string | undefined }
  translate: (base: WorkspaceBrowserProps['t']) => WorkspaceBrowserProps['t']
}

/** Browser capabilities for independent presentations. Mutations still go through the Host controllers. */
export interface WorkspaceBrowserService {
  /** Install one projection for this browser instance. The disposer restores ordinary Workspace browsing. */
  register(policy: WorkspaceBrowsePolicy): () => void
  /** Bind a publisher to the existing uiWorkspace Dock registrations, including earlier subscribers. */
  attachDock(publisher: import('./dock-unread.ts').DockUnreadFilters): () => void
  /** Empty Workspaces have no Session archive marker. */
  archivedEmptyTasks(): readonly WorkspaceId[] | undefined
  /** Store only the empty ids confirmed by the Host. */
  archiveEmptyTasks(ids: readonly WorkspaceId[]): void
  /** Publish a receipt. The disposer cannot dismiss a later notice from another contributor. */
  notify(notice: RowToast): () => void
}

declare module '@deepseek-ai/cordis' {
  interface Context { workspaceBrowser: WorkspaceBrowserService }
}

type SortInput = {
  orderBy: SessionOrderBy
  sessionOrderByAccount: BrowseInput['preferences']['sessionOrderByAccount'] | undefined
}

/**
 * Reconcile complete memberships independently of folds, search, and running status.
 * @param catalog - Current Session and Workspace memberships, including pins and archives.
 * @param primary - Sort mode and positions for the single menu or Projects.
 * @param tasks - Independent sort settings, or null when all Workspaces share the primary menu.
 * @returns Complete orders and membership for the active presentation.
 */
export function browseOrders(
  catalog: Pick<BrowseInput, 'workspaces' | 'list' | 'pinnedSessionIds' | 'archivedSessionIds'>,
  primary: SortInput, tasks: SortInput | null,
) {
  const { workspaces, list, pinnedSessionIds, archivedSessionIds } = catalog
  const source = pinOrderSource(workspaces, list, { pinnedSessionIds, archivedSessionIds })
  const current = currentRowSessionId(list)
  const blank = current !== undefined && list.byId[current]?.blank ? current : undefined
  const sort = (scope: OrderScope, { orderBy, sessionOrderByAccount }: SortInput) => ({
    scope, orderBy, orders: sectionOrders(source, scope, orderBy, sessionOrderByAccount, blank),
  })
  const projects = sort(tasks === null ? 'combined' : 'projects', primary)
  return {
    projects, tasks: tasks === null ? projects : sort('tasks', tasks),
    taskIds: source.taskIds, taskAccounts: source.taskAccounts,
  }
}

function accounts(input: BrowseInput) {
  const { preferences, actions, pinnedSessionIds, archivedSessionIds, orders: catalog } = input
  const view = (section: WorkspaceSection): BrowseView => {
    const settings = section === 'tasks' ? preferences.tasks : preferences
    const { scope, orderBy, orders } = catalog[section]
    const groupBy = settings?.groupBy ?? 'workspace'
    const archivedFilter = settings?.archivedFilter ?? 'default'
    const flatKey = section === 'tasks' ? TASK_FLAT_ORDER_KEY : FLAT_SESSION_ORDER_KEY
    return {
      groupBy, orderBy, archivedFilter, orders, flatKey, flat: orders[flatKey] ?? [],
      rowState: { pinnedSessionIds, archivedSessionIds, archivedFilter },
      saveSessionOrder: (key, order) => { actions.setSessionOrder(key, order, orders, scope) },
      pickOrder: (mode) => { actions.setOrderBy(mode, orders, scope) },
      pickGroup: (mode) => { actions.setGroupBy(mode, section) },
      pickFilter: (filter) => { actions.setArchivedFilter(filter, section) },
      leaveArchivedOnly: () => { actions.setArchivedFilter('default', section) },
    }
  }
  return { view, taskIds: catalog.taskIds, taskAccounts: catalog.taskAccounts }
}

/** Row and ordering operations shared by the built-in and registered projections. */
export const browseTools = { accounts, deriveGroups, owningGroupKey, owningParentFolder, pinnedSectionMembers, ungroupedKey: UNGROUPED_KEY }

/**
 * Browse all Workspaces together without altering any saved section, task or pin preferences.
 * @param input - Current browser snapshots and user actions.
 * @returns One ordinary grouped or flat list.
 */
export function defaultBrowse(input: BrowseInput): BrowseLayout {
  const { workspaces, list, preferences, statuses, revealSessionId, t } = input
  const primary = accounts(input).view('projects')
  const flat = primary.groupBy === 'flat'
  const section: BrowseSection = {
    id: 'projects', label: t(flat ? 'section.sessions' : 'section.workspaces'), revealSessionId,
    controls: { section: 'projects', primary: true, optionsLabel: t('viewOptions.label'), addLabel: t('workspace.add') },
    view: primary,
  }
  if (flat) section.flat = { ids: primary.flat, pinned: false, hideWhenEmpty: false }
  else if (input.browsing) {
    const ordered = workspaces.map(item => ({ ...item,
      sessionIds: primary.orders[item.workspaceId] ?? item.sessionIds }))
    const parents = new Map<string, WorkspaceId>()
    if (primary.groupBy === 'workspace-tree') {
      const paths = new Map<string, WorkspaceId | undefined>()
      for (const item of ordered) paths.set(item.path, paths.has(item.path) ? undefined : item.workspaceId)
      const unique = [...paths.keys()].filter(path => paths.get(path) !== undefined)
      for (const item of ordered) {
        const path = owningParentFolder(item.path, unique)
        const parent = path === undefined ? undefined : paths.get(path)
        if (parent !== undefined) parents.set(item.workspaceId, parent)
      }
    }
    const expanded = new Set<string>(parents.values())
    for (const [key, value] of Object.entries(preferences.groupExpansion)) {
      if (value) expanded.add(key)
      else expanded.delete(key)
    }
    const groups = deriveGroups(list, ordered, primary.rowState, statuses, {
      expandedGroups: [...expanded], ungroupedOrder: primary.orders[UNGROUPED_KEY] ?? [], includePinned: true,
    })
    section.trees = [{ key: 'workspaces', label: t('section.sessions'), workspaces: ordered, groups, parents,
      revealGroup: revealSessionId === undefined ? undefined : owningGroupKey(workspaces, revealSessionId) }]
  }
  const animationResetKey = JSON.stringify([primary.groupBy, primary.orderBy, primary.archivedFilter])
  return { sections: [section], pinnedIds: new Set(), animationResetKey }
}
