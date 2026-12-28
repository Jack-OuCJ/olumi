/** Group the complete catalog before selecting visible lists or rendering rows. */
import type { WorkspaceId, WorkspaceView } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionSearchArchived } from '@deepseek-ai/dsh-api-session-controller/client'
import type {
  BrowseInput, BrowseLayout, BrowseSection, BrowseTree, BrowseView, WorkspaceBrowsePolicy, WorkspaceSection,
} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { initialWorkspaceTitle, taskDay, taskDayLabel, todayKey, type SectionForWorkspace, type SectionTranslate } from '../task-days.ts'
import { createSectionDrag } from './section-drag.ts'
import css from './Sections.module.css'

type Tools = Parameters<WorkspaceBrowsePolicy['project']>[1]
type GroupNode = BrowseTree['groups'][number]

/**
 * Only workspaces in the same section and date can be ancestors or drag siblings.
 * @param sectionForWorkspace - Classifier from the Workspace service.
 * @param workspaces - Full inventory, including rows hidden by the archive filter.
 * @param orderedWorkspaces - Visible rows with the Session order used for dragging.
 * @param nest - Which sections honor folder ancestry within each tree.
 * @param today - Local calendar reference in milliseconds.
 * @returns Visible drag buckets and parents, plus tree membership for the full inventory.
 */
function workspaceTrees(
  { owningParentFolder, ungroupedKey }: Tools,
  sectionForWorkspace: SectionForWorkspace,
  workspaces: readonly WorkspaceView[], orderedWorkspaces: readonly WorkspaceView[],
  nest: Record<WorkspaceSection, boolean>, today: number,
): {
  buckets: Map<string, WorkspaceView[]>
  treeKey: (id: string) => string
  parents: Map<string, WorkspaceId | undefined>
} {
  const keys = new Map<string, string>([[ungroupedKey, 'recent']])
  const treeKey = (id: string) => keys.get(id) ?? 'projects'
  const folders = new Map<string, Map<string, WorkspaceId | undefined>>()
  for (const workspace of workspaces) {
    const day = taskDay(sectionForWorkspace, workspace, today)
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
function sectionGroups(groups: readonly GroupNode[], treeKey: (id: string) => string): {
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

const archived: Record<BrowseView['archivedFilter'], SessionSearchArchived> = { default: 'exclude', show: 'include', only: 'only' }

function sectionView(section: WorkspaceSection, input: BrowseInput, tools: Tools, accounts: ReturnType<Tools['accounts']>) {
  const { list, workspaces, preferences } = input
  const view = accounts.view(section)
  const tasks = section === 'tasks'
  const hidden = tasks && view.archivedFilter === 'default' ? new Set(input.archivedSessionIds) : undefined
  const empty = new Set(preferences.archivedEmptyTasks)
  const ordered = workspaces.filter((workspace) => {
    if (accounts.taskAccounts.has(workspace.workspaceId) !== tasks) return false
    // Host membership includes Sessions still awaiting their summaries.
    if (!hidden) return true
    if (!workspace.sessionIds.length) return !empty.has(workspace.workspaceId)
    return workspace.sessionIds.some(id => !hidden.has(id))
  }).map(item => ({ ...item, sessionIds: view.orders[item.workspaceId] ?? item.sessionIds }))
  const catalog = { ...list, ids: list.ids.filter(id => accounts.taskIds.has(id) === tasks) }
  const pinned = tools.pinnedSectionMembers(catalog, view.rowState)
  const ordinary = view.flat.filter(id => accounts.taskIds.has(id) === tasks && !pinned.has(id))
  return { ...view, ordered, catalog, pinned, ordinary }
}

function project(input: BrowseInput, tools: Tools, translate: SectionTranslate, sectionForWorkspace: SectionForWorkspace): BrowseLayout {
  const { browsing, workspaces, preferences, wide, revealSessionId, now, statuses, actions, t } = input
  const { groupExpansion, sectionExpansion: expansion } = preferences
  const { ungroupedKey } = tools
  const accounts = tools.accounts(input)
  const projects = sectionView('projects', input, tools, accounts)
  const tasks = sectionView('tasks', input, tools, accounts)
  const pinnedIds = new Set([...projects.pinned, ...tasks.pinned])
  const pinnedRows = projects.flat.filter(id => pinnedIds.has(id))
  const ordered = [...projects.ordered, ...tasks.ordered]
  const { buckets, treeKey, parents } = workspaceTrees(tools, sectionForWorkspace, workspaces, ordered, {
    projects: projects.groupBy === 'workspace-tree', tasks: tasks.groupBy === 'workspace-tree',
  }, now)
  const ancestors = new Set(parents.values())
  const expandedGroups = ordered.filter(({ workspaceId }) => groupExpansion[workspaceId] ?? ancestors.has(workspaceId))
    .map(workspace => workspace.workspaceId as string)
  expandedGroups.push(ungroupedKey)
  const groups = [projects, tasks].flatMap((view) => {
    if (!browsing || view.groupBy === 'flat') return []
    return tools.deriveGroups(view.catalog, view.ordered, view.rowState, statuses, {
      expandedGroups, ungroupedOrder: view.orders[ungroupedKey] ?? [],
    })
  })
  const { byTree, days } = sectionGroups(groups, treeKey)
  const revealPinned = revealSessionId !== undefined && pinnedIds.has(revealSessionId)
  const revealGroup = revealPinned || revealSessionId === undefined ? undefined : tools.owningGroupKey(workspaces, revealSessionId)
  const revealTree = revealGroup === undefined ? undefined : treeKey(revealGroup)
  const treeSection = revealTree === undefined || revealTree === 'projects' || revealTree === 'recent' ? revealTree : 'tasks'
  const revealSection = revealPinned ? 'pinned' : treeSection
  const labels = {
    pinned: translate('section.pinned'), projects: translate('section.workspaces'),
    tasks: translate('section.tasks'), recent: translate('group.ungrouped'),
  }
  const tree = (key: string): BrowseTree => ({
    key, label: t('section.sessions'), groups: byTree.get(key) ?? [], parents, workspaces: buckets.get(key) ?? [],
    revealGroup: revealTree === key ? revealGroup : undefined,
    hideGroupHeader: key === 'recent',
    expandLabel: key === 'projects' ? n => translate('sessions.expandProject', { n }) : undefined,
  })
  const dayTree = (key: string): BrowseTree => {
    const expanded = revealTree === key || (expansion?.[key] ?? key === todayKey(now))
    return { ...tree(key), label: taskDayLabel(key, now, translate), disclosure: {
      expanded, toggle: () => { actions.setSectionExpanded(key, !expanded) },
      menu: () => ({ kind: 'taskDay', value: { key } }),
    } }
  }
  const sections: BrowseSection[] = []
  const order = preferences.sectionOrder ?? (['pinned', 'projects', 'tasks', 'recent'] as const)
  for (const id of order) {
    const recent = id === 'recent'
    const pinned = id === 'pinned'
    const primary = id === 'projects'
    if (pinned && (!browsing || !pinnedRows.length)) continue
    if (id === 'tasks' && !wide) continue
    if (recent && !byTree.has('recent')) continue
    const view = id === 'tasks' ? tasks : projects
    const flat = !recent && !pinned && view.groupBy === 'flat'
    const section: BrowseSection = {
      id, view, label: primary && flat ? t('section.sessions') : labels[id],
      revealSessionId: pinned === revealPinned ? revealSessionId : undefined,
    }
    if (primary || id === 'tasks') section.controls = {
      section: id, primary,
      optionsLabel: primary ? t('viewOptions.label') : translate('viewOptions.tasks'),
      addLabel: primary ? t('workspace.add') : translate('workspace.addTask'),
    }
    if (!flat) {
      const expanded = id === revealSection || (recent ? groupExpansion[ungroupedKey] ?? false : expansion?.[id] ?? true)
      section.disclosure = { expanded, groupKey: recent ? ungroupedKey : undefined, toggle: () => {
        if (recent) actions.setGroupExpanded(ungroupedKey, !expanded)
        else actions.setSectionExpanded(id, !expanded)
      } }
    }
    if (pinned || flat) {
      if (pinned) section.view = { ...view, rowState: { ...view.rowState, archivedFilter: 'default' } }
      section.flat = { ids: pinned ? pinnedRows : view.ordinary, pinned,
        hideWhenEmpty: view.archivedFilter !== 'only' && (pinnedRows.length > 0 || id === 'tasks') }
    } else if (id === 'tasks') {
      section.trees = days.map(dayTree)
      section.empty = !days.length && view.archivedFilter === 'only'
    } else if (byTree.has(id) || view.archivedFilter === 'only' || (!byTree.size && !pinnedRows.length)) {
      section.trees = [tree(id)]
    }
    sections.push(section)
  }
  // Advance by a local calendar day, including on daylight-saving transitions.
  const next = new Date(now)
  next.setHours(24, 0, 0, 0)
  return {
    sections, pinnedIds, refreshAt: next.getTime(),
    animationResetKey: JSON.stringify([projects.groupBy, projects.orderBy, projects.archivedFilter,
      tasks.groupBy, tasks.orderBy, tasks.archivedFilter, [...pinnedIds].sort()]),
    onRevealed: () => {
      if (!revealSection || revealSection === 'recent') return
      actions.setSectionExpanded(revealSection, true)
      if (revealSection === 'tasks' && tasks.groupBy !== 'flat' && revealTree) actions.setSectionExpanded(revealTree, true)
    },
  }
}

/**
 * @param t - Live section dictionary for this plugin instance.
 * @param sectionForWorkspace - Classifier shared with Session ordering and archive actions.
 * @returns Section projection, gesture, search and directory adoption policy.
 */
export function createSections(t: SectionTranslate, sectionForWorkspace: SectionForWorkspace): WorkspaceBrowsePolicy {
  return {
    // The browser freezes its snapshots. Keep the CSS module's loader proxy outside the store.
    classes: {
      section: css.section, expanded: css.expanded, heading: css.heading, actions: css.actions,
      sectionToggle: css.sectionToggle, groupToggle: css.groupToggle, twist: css.twist,
      fold: css.fold, foldBody: css.foldBody, list: css.list, overflow: css.overflow,
    },
    project: (input, tools) => project(input, tools, t, sectionForWorkspace),
    createGesture: createSectionDrag,
    // One stream spans both sections. Only a shared filter can exclude hits before ranking.
    search: (workspaces, projects, tasks) => {
      if (projects === tasks) return { searchFilter: projects, archivedSearch: archived[projects] }
      const taskIds = new Set(workspaces.filter(item => sectionForWorkspace(item) === 'tasks').flatMap(item => item.sessionIds))
      return { searchFilter: id => taskIds.has(id) ? tasks : projects, archivedSearch: 'include' }
    },
    translate: base => (key, params) => {
      if (key === 'delete.desc' || key === 'group.ungrouped' || key === 'section.workspaces') return t(key, params)
      return base(key, params)
    },
    picker: (title, section) => ({
      title: initialWorkspaceTitle(sectionForWorkspace, title, section) ?? title,
      error: (workspace) => {
        const owner = sectionForWorkspace(workspace)
        if (owner === section) return undefined
        return t('folderError.section', { section: t(owner === 'tasks' ? 'section.tasks' : 'section.workspaces') })
      },
    }),
  }
}
