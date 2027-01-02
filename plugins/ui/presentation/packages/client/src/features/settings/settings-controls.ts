import * as React from 'react'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { PREFS } from '../../../../contracts/src/prefs.ts'
import { ROW_CONTROLS } from 'virtual:dsh-claude-style/settings-controls'
import { SEGMENT_CLASS } from '../../shared/segment-control'
import { ClaudeStyleSegmentGroup } from '../../shared/segment-group'
import { ClaudeStyleSwitch } from '../../shared/settings-switch'
export { ClaudeStyleSwitch } from '../../shared/settings-switch'
import { windowsDesktop } from '../../../../engine/src/desktop-band.ts'
import { headerRowsOf, prefYielded, settingsRowsOf } from '../../core/feature'
import { featureCopy } from '../../core/i18n'
import { motionReduced } from '../../core/prefs'
import { peerPresent } from '../../shared/peer-plugin'
import { copy, sharedLine } from './copy'
import type { Feature, FeatureSettingsRow } from '../../core/feature'
import type { Prefs } from '../../constants'
import type { SettingsGroupId, SettingsRowSlot, SettingsTabId } from '../../core/feature'
import type { QuickProvidersHandle } from './quick-providers'

/**
 * The settings page's controls: the segmented control, the switch, the row
 * shell and the indented sub-row. Every tab builds its rows from these, so
 * the page reads as one control set whichever tab is open.
 *
 * The segmented controls reuse the shared `.dsh-claude-segments` /
 * `.dsh-claude-segment` classes and sliding highlight — the same control the
 * composer's permission picker uses — so the two read as one design instead
 * of two lookalikes.
 */

/**
 * One choice of a segmented control. Its value type is the preference's own, so
 * a control that writes one hands back a value the table carries.
 */
export interface SegmentOption<V extends string = string> {
  value: V
  label: string
}

export type SettingsControls = ReturnType<typeof createSettingsControls>

/** What a tab's rows are built from on every render of the page (settings.ts). */
export interface SettingsView {
  close?: () => void
  prefs: Prefs
  write(patch: Partial<Prefs>): void
  pending?(field: keyof Prefs): boolean
  editingResult?(field: keyof Prefs): boolean
  feedback?(field: keyof Prefs): React.ReactNode
  controls: SettingsControls
  /** The control a manifest row places in the header of the row for this preference, or null (headerAside). */
  aside(parent: keyof Prefs): React.ReactElement | null
  quickTrigger: React.RefObject<HTMLButtonElement | null>
  quickProviderApi(): QuickProvidersHandle | null
  username: {
    value: string
    onChange(e: React.ChangeEvent<HTMLInputElement>): void
    onCompositionStart(e: React.CompositionEvent<HTMLInputElement>): void
    onCompositionEnd(e: React.CompositionEvent<HTMLInputElement>): void
    onBlur(): void
    onKeyDown(e: React.KeyboardEvent<HTMLInputElement>): void
  }
}

/** One row of a tab, with its place among the slot's rows and the switch rows the manifests add (D76). */
export interface SettingsRow {
  rank: number
  node: React.ReactNode
}

export interface SettingsItem extends SettingsRow {
  pref: keyof Prefs
  labels: string[]
  parent?: keyof Prefs
  requires?: keyof Prefs
  preview?: boolean
  fields?: (keyof Prefs)[]
  hidden?: boolean
}

/**
 * One labelled group inside a grouped settings tab: its heading label and any
 * imperative rows the tab supplies alongside manifest-owned rows.
 */
export interface SettingsGroup {
  id: SettingsGroupId | SettingsTabId
  label(): string
  action?(view: SettingsView): React.ReactElement
  rows?(view: SettingsView): SettingsItem[]
}

/** A category owns its label and ordered groups, including single-group pages. */
export interface SettingsTab {
  id: SettingsTabId
  label(): string
  groups(view: SettingsView): SettingsGroup[]
  notice?(): string | null
}

/** Match only public, localized copy, never the control's value or rendered children. */
export function matchesSettings(query: string, labels: readonly string[], description?: string): boolean {
  const term = query.trim().toLowerCase()
  return !term || labels.some(label => label.toLowerCase().includes(term)) || !!description?.toLowerCase().includes(term)
}

/** Resolve dependencies across groups, but only among rows already visible on the page. */
function matchingRows(groups: { title: string; rows: SettingsItem[] }[], query: string, editing: SettingsView['editingResult']) {
  const byPref = new Map(groups.flatMap(group => group.rows.map(row => [row.pref, row] as const)))
  const selected = new Set<keyof Prefs>()
  function include(row?: SettingsItem) {
    if (!row || selected.has(row.pref)) return
    selected.add(row.pref)
    if (row.parent) include(byPref.get(row.parent))
    if (row.requires) include(byPref.get(row.requires))
  }
  for (const { title, rows } of groups) {
    const whole = matchesSettings(query, [title])
    for (const row of rows) {
      // A changed parent may hide the only matching child. Retain the
      // parent (not the hidden child) until its write or retry succeeds.
      if (whole || matchesSettings(query, row.labels) || editing?.(row.pref) || editing && row.fields?.some(editing)) include(row)
    }
  }
  return selected
}

/** The host filters its resident basics; the rest use the same ranked rows in browse and search. */
export function tabRows(tab: SettingsTab, view: SettingsView, query = '', basics?: React.ReactNode): React.ReactNode[] {
  const nodes: React.ReactNode[] = []
  const searching = !!query.trim()
  const groups = tab.groups(view).map(group => ({
    id: group.id,
    title: group.label(),
    action: group.action,
    rows: [...(group.rows?.(view) ?? []), ...featureRows(group.id, view)]
      .filter(row => !searching || !row.hidden).sort((a, b) => a.rank - b.rank),
  }))
  const category = tab.label()
  const selected = matchesSettings(query, [category]) ? null : matchingRows(groups, query, view.editingResult)
  for (const { id, title, action, rows } of groups) {
    const visible = selected ? rows.filter(row => selected.has(row.pref) || (row.preview && row.parent && selected.has(row.parent))) : rows
    const resident = id === 'general' && basics != null && basics !== false
    if (!visible.length && !resident) continue
    const heading = searching ? `${category} · ${title}` : title
    const headingProps = { role: 'heading', 'aria-level': 3 }
    nodes.push(action
      ? React.createElement('div', { key: `group-${id}`, className: 'dsh-claude-settings-group dsh-claude-settings-row-head' },
        React.createElement('div', { ...headingProps, className: 'dsh-claude-settings-row-text' }, heading), action(view))
      : React.createElement('div', { key: `group-${id}`, className: 'dsh-claude-settings-group', ...headingProps }, heading))
    if (resident) nodes.push(React.createElement(React.Fragment, { key: 'resident-basics' }, basics))
    for (const row of visible) {
      nodes.push(row.node)
      if (!view.feedback || row.hidden) continue
      for (const field of [row.pref, ...(row.fields ?? [])]) {
        const feedback = view.feedback(field)
        if (feedback != null) nodes.push(React.createElement(React.Fragment, { key: `feedback-${field}` }, feedback))
      }
    }
  }
  if (!nodes.length) return []
  const notice = tab.notice === undefined ? null : tab.notice()
  if (notice === null) return nodes
  return [React.createElement('div', { key: `notice-${tab.id}`, className: 'dsh-claude-settings-notice dsh-claude-settings-tab-notice', role: 'note' }, notice), ...nodes]
}

/**
 * One line of a row's copy: the owning feature's own line, or this page's own
 * for a line two features' rows share (D76).
 */
function rowLine(feature: Feature, key: string) {
  return feature.copy === undefined || feature.copy[key] === undefined ? sharedLine(key) : featureCopy(feature.copy, key)
}

/** The slot's manifest rows by preference, for the rows that stand under another. */
function rowsByPrefOf(slot: SettingsRowSlot) {
  return new Map(settingsRowsOf(slot).map(({ row }) => [row.pref, row]))
}

/**
 * Whether a preference is off: a switch stored `false`, or a choice stored its
 * own `off`.
 */
function isOff(prefs: Prefs, pref: keyof Prefs) {
  const stored = prefs[pref]
  return stored === false || stored === 'off'
}

/**
 * Whether a row cannot act right now: the preference it stands under is off,
 * the row above it cannot act either, or its own requirement is unmet.
 */
function blocked(row: FeatureSettingsRow, seen: ReadonlySet<string>, prefs: Prefs, rowsByPref: ReadonlyMap<keyof Prefs, FeatureSettingsRow>): boolean {
  if (isOff(prefs, row.pref)) return true
  if (row.requires !== undefined && !row.requires.values.includes(String(prefs[row.requires.pref]))) return true
  if (row.windowsOnly === true && !windowsDesktop()) return true
  if (row.parent !== undefined && !seen.has(row.parent)) {
    const parent = rowsByPref.get(row.parent)
    if (parent !== undefined && blocked(parent, new Set([...seen, row.parent]), prefs, rowsByPref)) return true
  }
  return false
}

/**
 * What one manifest row draws: its title and description lines, its control and
 * whether it refuses input. The control follows the preference's own
 * declaration (packages/contracts/src/prefs.ts): a boolean is an on/off switch,
 * a choice a segmented control over the values the table carries, each labelled
 * by the row's own copy.
 *
 * A row refuses input and says why where it cannot act: a preference its
 * feature yields for (dsh-chat-ux on the page, managedDesc), one that only
 * works under another preference's values (`requires`), one standing under a row
 * that cannot act either (`parent`: the switch above it is off, or that row is
 * itself waiting), and one acting on the Windows desktop window alone
 * (`windowsOnly`) on every page that is not that window. A row sharing its
 * reach with a plugin on the page (`sharedWith`) keeps answering and names what
 * that plugin took.
 */
function featureRowParts(feature: Feature, row: FeatureSettingsRow, view: SettingsView, rowsByPref: ReadonlyMap<keyof Prefs, FeatureSettingsRow>) {
  const controls = view.controls
  const pref = row.pref
  const spec = PREFS[pref]
  const yielded = prefYielded(pref)
  const title = row.title === undefined ? null : rowLine(feature, row.title)
  const desc = row.desc === undefined ? '' : rowLine(feature, row.desc)
  const requires = row.requires
  const waits = requires !== undefined && !requires.values.includes(String(view.prefs[requires.pref]))
    ? rowLine(feature, requires.note)
    : null
  const offWindows = row.windowsOnly === true && !windowsDesktop()
  const above = row.parent === undefined ? undefined : rowsByPref.get(row.parent)
  const parentBlocked = above !== undefined && blocked(above, new Set([row.parent as string]), view.prefs, rowsByPref)
  const stored = view.prefs[pref]
  // The row's key and its values are the table's data: the clamp holds them.
  const write = (value: string | boolean) => { view.write({ [pref]: value } as Partial<Prefs>) }
  // The row's own value never disables it: that is what the reader changes.
  const off = yielded || waits !== null || offWindows || parentBlocked
  // A row the feature draws itself renders its own control (D76); every other
  // row follows the preference's own type.
  const own = row.control === undefined ? undefined : ROW_CONTROLS[feature.id]?.[row.control]
  const sides = row.switch
  const control = own !== undefined
    ? React.createElement(own, { prefs: view.prefs, write: view.write, disabled: off, close: view.close })
    : spec.type === 'boolean'
      ? controls.toggle(stored !== false, write, off)
      : sides !== undefined
        ? controls.toggle(stored === sides.on, value => { write(value ? sides.on : sides.off) }, off)
        : controls.segment(
          (spec.type === 'choice' ? spec.values : []).map((value: string) => ({ value, label: rowLine(feature, row.choiceLabels?.[value] ?? value) })),
          String(stored),
          write,
          off,
        )
  const still = row.stillWhenReduced === true && motionReduced()
  // A row sharing its reach with a plugin on the page keeps answering and names what that plugin took (D111).
  const shared = row.sharedWith !== undefined && peerPresent(row.sharedWith.plugin) ? rowLine(feature, row.sharedWith.note) : null
  const note = waits ?? shared ?? (offWindows ? sharedLine('windowsOnlyNote') : still ? sharedLine('motionStillNote') : null)
  // A yielded row says who manages it even when it carries no description of
  // its own: the switch rows over the preview cards have none.
  const described = yielded
    ? managedDesc(desc, true)
    : (row.desc === undefined && note === null ? null : noteDesc(desc, note))
  const ownStatus = row.status === undefined ? undefined : ROW_CONTROLS[feature.id]?.[row.status]
  const status = ownStatus === undefined ? null : React.createElement(ownStatus, { key: 'status', prefs: view.prefs, write: view.write, disabled: off })
  const description = status === null ? described : described === null ? status : [described, status]
  const ownAside = row.asideControl === undefined ? undefined : ROW_CONTROLS[feature.id]?.[row.asideControl]
  const aside = ownAside === undefined
    ? null
    : React.createElement(
      'div',
      { key: `aside-${row.pref}`, className: 'dsh-claude-settings-row-aside' },
      React.createElement(ownAside, { prefs: view.prefs, write: view.write, disabled: off }),
    )
  return { title, description, control, aside, off, drawn: own !== undefined, labels: [title ?? '', desc, yielded ? copy('chatUxManaged') : note ?? ''] }
}

/**
 * Whether any ancestor in a row's `parent` chain is stored off (`false` or
 * `'off'`). Titled sub-rows fold away while an ancestor switch is off; untitled
 * preview-card sub-rows stay mounted and dim with their switch.
 */
function ancestorOff(
  row: FeatureSettingsRow,
  seen: ReadonlySet<string>,
  prefs: Prefs,
  rowsByPref: ReadonlyMap<keyof Prefs, FeatureSettingsRow>,
): boolean {
  if (row.parent === undefined || seen.has(row.parent)) return false
  if (isOff(prefs, row.parent)) return true
  const above = rowsByPref.get(row.parent)
  if (above === undefined) return false
  return ancestorOff(above, new Set([...seen, row.parent]), prefs, rowsByPref)
}

/** Nesting depth along the `parent` chain (`0` top-level, `1` direct child, `2+` nested child). */
function parentDepth(
  row: FeatureSettingsRow,
  seen: ReadonlySet<string>,
  rowsByPref: ReadonlyMap<keyof Prefs, FeatureSettingsRow>,
): number {
  if (row.parent === undefined || seen.has(row.parent)) return 0
  const above = rowsByPref.get(row.parent)
  if (above === undefined) return 1
  return 1 + parentDepth(above, new Set([...seen, row.parent]), rowsByPref)
}

/** These editors write several fields through one manifest row. Only expose their expanded labels. */
function embeddedFields(feature: Feature, pref: keyof Prefs, prefs: Prefs, labels: string[]): (keyof Prefs)[] {
  if (pref === 'contextDisplay') {
    labels.push(...['contextRampTitle', 'contextRampDesc', 'contextNumbersTitle'].map(key => rowLine(feature, key)))
    return ['contextRampMode', 'contextRamp', 'contextNumbers']
  }
  if (pref === 'statsPosition' && prefs.statsPosition !== 'off') {
    const fields: (keyof Prefs)[] = ['statsFooterAlign', 'statsFooterCost', 'statsFooterTotal', 'statsFooterCache',
      'statsFooterSpeed', 'statsFooterTtft', 'statsFooterCounts']
    labels.push(rowLine(feature, 'statsMetricsTitle'), rowLine(feature, 'statsMetricsDesc'),
      ...fields.map(field => rowLine(feature, `${field}Title`)))
    if (prefs.statsFooterCost && prefs.billingCurrency === 'off') labels.push(rowLine(feature, 'statsCostBillingOffNote'))
    return fields
  }
  return []
}

/**
 * The rows the feature manifests declare for a slot (D76): a tab of the strip,
 * or one of a tab's labelled groups. A row placed in a header (`placement`)
 * stands in its parent's row instead (headerAside); a titled sub-row whose
 * ancestor `parent` is off folds out of the list.
 */
function featureRows(slot: SettingsRowSlot, view: SettingsView): SettingsItem[] {
  const controls = view.controls
  const rowsByPref = rowsByPrefOf(slot)
  return settingsRowsOf(slot)
    .filter(({ row }) => row.placement !== 'header' && !(row.title !== undefined && ancestorOff(row, new Set(), view.prefs, rowsByPref)))
    .map(({ feature, row }) => {
      const depth = parentDepth(row, new Set(), rowsByPref)
      const { title, description, control, aside, off, drawn, labels } = featureRowParts(feature, row, view, rowsByPref)
      // A feature's own control (preview cards, an inline field) renders through
      // `row()` so block vs inline layout follows `controlLayout`.
      const node = row.parent === undefined || drawn
        ? controls.row(row.pref, title, description, control, {
          disabled: off,
          block: drawn && row.controlLayout !== 'inline',
          sub: row.parent !== undefined,
          nested: depth >= 2,
          experimental: row.experimental === true,
          aside,
        })
        : controls.subRow(row.pref, title ?? '', description, control, !off, row.experimental === true, depth >= 2)
      const fields = drawn ? embeddedFields(feature, row.pref, view.prefs, labels) : []
      return { rank: row.rank, node, labels, fields, pref: row.pref, parent: row.parent, requires: row.requires?.pref, preview: !row.title }
    })
}

/**
 * The control a manifest row places in the header of the row for `parent`
 * (FeatureSettingsRow.placement), named by that row's title; null where no row
 * is placed there. The parent's tab hands the result to `row()` as `aside`. A
 * header carries one control.
 */
export function headerAside(parent: keyof Prefs, view: SettingsView): React.ReactElement | null {
  const entries = headerRowsOf(parent)
  if (entries.length === 0) return null
  if (entries.length > 1) throw new Error(`settings: ${entries.length} rows are placed in the header of "${parent}"; a header carries one control`)
  const { feature, row } = entries[0]
  const { title, control } = featureRowParts(feature, row, view, rowsByPrefOf(row.tab))
  if (title === null) throw new Error(`settings: the header row of "${row.pref}" has no title for its accessible name`)
  const named = React.isValidElement(control) && control.type === ClaudeStyleSwitch
    ? React.cloneElement(control as React.ReactElement<{ label?: string }>, { label: title })
    : control
  return React.createElement('div', { key: `aside-${row.pref}`, className: 'dsh-claude-settings-row-aside', role: 'group', 'aria-label': title }, named)
}

/** A row's description, with the line naming the plugin that manages it while one does. */
export function managedDesc(text: string, managed: boolean): React.ReactNode {
  return noteDesc(text, managed ? copy('chatUxManaged') : null)
}

/**
 * A row's description, with `note` added below in the accent colour, so a row
 * that refuses input says why where the eye already is.
 *
 * The description states the row's reach and nothing else; a note carries the
 * one thing the reader has to do about it (D98). The strings come from the
 * feature's copy file, where the same rule holds.
 */
export function noteDesc(text: string | null, note: string | null): React.ReactNode {
  if (note === null) return text
  const noteNode = React.createElement('span', { key: 'note', className: 'dsh-claude-settings-row-note' }, note)
  return text === null || text === '' ? noteNode : [text, noteNode]
}
/**
 * The control builders. They hold no state of their own: every value and
 * every write arrives through the arguments, so one set serves every tab.
 * @returns { segment, toggle, row, subRow }.
 */
export function createSettingsControls() {
  /**
   * A segmented control. `disabled` greys the whole group out and stops it
   * answering (a sub-row whose parent is off).
   */
  function segment<V extends string>(options: readonly SegmentOption<V>[], active: string, onPick: (value: V) => void, disabled?: boolean) {
    const buttons: React.ReactElement[] = []
    for (let i = 0; i < options.length; i++) {
      buttons.push(React.createElement(
        'button',
        {
          key: options[i].value,
          type: 'button',
          className: SEGMENT_CLASS,
          disabled: disabled === true,
          'data-active': options[i].value === active ? '' : undefined,
          'aria-pressed': options[i].value === active ? 'true' : 'false',
          onClick: (value => () => {
            if (value !== active) onPick(value)
          })(options[i].value),
        },
        options[i].label,
      ))
    }
    return React.createElement(ClaudeStyleSegmentGroup, null, buttons)
  }

  /** An on/off switch; `row()` names it after the row it lands in. */
  function toggle(on: boolean, onPick: (value: boolean) => void, disabled?: boolean) {
    return React.createElement(ClaudeStyleSwitch, { on, onPick, disabled })
  }

  /** A row's text half: the title over the description; a row whose control is the explanation (a preview card) carries no description. */
  function rowText(title: string, description: React.ReactNode, experimental?: boolean) {
    return React.createElement(
      'div',
      { className: 'dsh-claude-settings-row-text' },
      title === '' ? null : React.createElement(
        'div',
        { className: 'dsh-claude-settings-row-title', 'data-experimental': experimental === true ? '' : undefined },
        title,
        // The tag is the host's own control, the one its plugin page marks an experimental package with.
        experimental === true ? React.createElement(Tag, { tone: 'info', className: 'dsh-claude-settings-row-tag' }, sharedLine('experimental')) : null,
      ),
      description === null ? null : React.createElement('div', { className: 'dsh-claude-settings-row-desc' }, description),
    )
  }

  /**
   * One row: title and description on the left, the control on the right.
   * A block row stacks its control under the text across the row's full
   * width. A row carrying a segmented control is marked as such: that control
   * is wide, and the stylesheet keeps it on the right while it fits and gives it
   * the next line when it does not (settings.css). A disabled row is announced
   * as such; its control is built disabled by the caller and its description
   * says why.
   *
   * A row with no title is the option under the switch that turns it on (the
   * Motion tab's preview cards), whose own controls carry their accessible
   * names: with no description either it is the control alone, across the row,
   * and with a note it carries that line over the cards. `sub`
   * marks a titled row that belongs to the row above it the same way, so the
   * group keeps no hairline between its members. `mark` names the row on the
   * element for a stylesheet that has to single it out.
   *
   * `aside` is a control that stands in the title line, across from the text,
   * above the block's own content: the switch or choice that belongs to the
   * block under it. It belongs to a block row, whose content has no right-hand
   * slot of its own.
   *
   * `lead` is a quieter control the row shows ahead of its own, such as the
   * button that opens what the control governs.
   */
  function row(key: string, title: string | null, description: React.ReactNode, control: React.ReactNode, options?: { block?: boolean, disabled?: boolean, sub?: boolean, nested?: boolean, experimental?: boolean, mark?: string, aside?: React.ReactElement | null, lead?: React.ReactElement | null }) {
    const classes = ['dsh-claude-settings-row']
    if (options?.block) classes.push('dsh-claude-settings-row-block')
    else if (React.isValidElement(control) && control.type === ClaudeStyleSegmentGroup) classes.push('dsh-claude-settings-row-segment')
    // A row with no title is the option that belongs to
    // the switch above it, and `sub` is the same belonging for a titled row
    // (the precise status line under that switch): the stylesheet keeps the
    // group's members together, with no hairline between them (settings.css).
    if (options?.sub === true || title === null) classes.push('dsh-claude-settings-row-sub')
    if (options?.nested === true) classes.push('dsh-claude-settings-row-sub-nested')
    // The switch has no text of its own; its name is this row's title.
    const named = React.isValidElement(control) && control.type === ClaudeStyleSwitch
      ? React.cloneElement(control as React.ReactElement<{ label?: string }>, { label: title ?? '' })
      : control
    const disabled = options?.disabled === true
    const text = title === null && description === null ? null : rowText(title ?? '', description, options?.experimental)
    const aside = options?.aside ?? null
    if (aside !== null && options?.block !== true) throw new Error(`settings: the row "${key}" carries an aside without being a block row`)
    return React.createElement(
      'div',
      { className: classes.join(' '), key, 'aria-disabled': disabled ? 'true' : undefined, 'data-disabled': disabled ? '' : undefined, 'data-dsh-claude-settings-row': options?.mark },
      aside === null ? text : React.createElement('div', { className: 'dsh-claude-settings-row-head' }, text, aside),
      options?.lead ?? null,
      named,
    )
  }

  /**
   * A row that belongs to the row above it: indented under its parent with a
   * vertical guide rule, and disabled while the parent cannot act.
   */
  function subRow(key: string, title: string, description: React.ReactNode, control: React.ReactNode, enabled: boolean, experimental?: boolean, nested?: boolean) {
    return row(key, title, description, control, { sub: true, nested, disabled: !enabled, experimental })
  }

  /** Keep a hand-built control and its searchable public text together. */
  function item(rank: number, pref: keyof Prefs, title: string, description: string | null, control: React.ReactNode,
    options?: Parameters<typeof row>[4] & Partial<Pick<SettingsItem, 'parent' | 'labels' | 'fields' | 'hidden'>>): SettingsItem {
    const labels = [title, description ?? '', ...(options?.labels ?? [])]
    const fields = [...(options?.fields ?? [])]
    if (options?.aside) {
      for (const entry of headerRowsOf(pref)) {
        if (entry.row.title) labels.push(rowLine(entry.feature, entry.row.title))
        fields.push(entry.row.pref)
      }
    }
    return {
      rank, pref, labels, fields, parent: options?.parent, hidden: options?.hidden,
      node: row(pref, title, description, control, options),
    }
  }

  return { segment, toggle, row, subRow, item }
}
