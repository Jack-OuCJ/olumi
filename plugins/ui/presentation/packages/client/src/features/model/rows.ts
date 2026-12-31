import { AUTO_POPOVER_ALL } from '../../constants'
import { levelOneSections as selectLevelOneSections } from './level-one'
import { readPrefs } from '../../core/prefs'
import { localized } from '../../core/i18n'
import { buildClaimedModelLabel, buildModelLabel, modelBrand } from './brand'
import { modelCopy, resolveModelCopy } from '../../shared/model-copy'
import { releaseTag } from './release-tag'
import { modelGroupName } from '../../shared/provider-name'
import { buildElement } from '../../../../engine/src/dom.ts'
import { POPOVER_CHECK_SVG, buildPopoverItem } from '../../shared/popover'
import { travelCardHeight } from './card-resize'
import type { createHoverIntent } from '../../shared/popover'
import type { HostContext } from '../../../../engine/src/host.ts'
import type { HostModelEntry, HostModelGroup } from '../../../../contracts/src/services.ts'
import { modelComparator as compareModelOrder } from './model-order'
import { copy } from './copy'

/**
 * Model picker rows: the row/cell builders and the two level-1 list selectors,
 * the row half of the model picker feature. createModelRows reaches the
 * feature's closure only through its options: ctx (the copy lookup),
 * pickModel(provider, modelId) (commit a row), subHoverIntent (the
 * More-models dwell/grace), isSubOpen() / closeSub() / openSub() (the
 * second level's state) and label (the
 * host's inline model label, when a plugin owns the row's words). The two SVG
 * strings stay at the fragment's top level; the pure ordering rules live in
 * model-order.ts.
 */
export const MODEL_CHEVRON_SVG = '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>'

/** A provider group's fold choice outlives the card and the page (D12). */
const GROUP_EXPANDED_KEY = 'olumi-ui:model-group-expanded:'

function readGroupExpanded(groupId: string): boolean | null {
  try {
    const stored = localStorage.getItem(GROUP_EXPANDED_KEY + groupId)
      ?? localStorage.getItem(`dsh-claude-style:model-group-expanded:${groupId}`)
    if (stored === 'true') return true
    if (stored === 'false') return false
    if (stored === null) return null
    throw new Error(`Invalid model group fold state: ${stored}`)
  } catch (error) {
    // The control must keep working when browser storage is unavailable or
    // damaged; the default still gives this group a valid state (D12).
    console.warn('dsh-claude-style: could not read a model group fold state:', error)
    return null
  }
}

function writeGroupExpanded(groupId: string, expanded: boolean): void {
  try {
    localStorage.setItem(GROUP_EXPANDED_KEY + groupId, String(expanded))
  } catch (error) {
    // The visible fold still follows the press; only its persistence is lost (D12).
    console.warn('dsh-claude-style: could not save a model group fold state:', error)
  }
}

/** Order rows with the same modelBrand lookup the row painter uses. */
export function modelComparator() {
  return compareModelOrder(modelBrand)
}

/**
 * The description line for one catalog model, in the shell's language, out of
 * the copy document the host half serves (D5). Resolution descends family rule →
 * tier rule → the catalog's own text; family rules are ordered and anchored, so
 * one product line's rule never claims another's model, and a model the table
 * has never seen answers with the catalog's own line: a name-only row beats an
 * invented one.
 *
 * The identity a rule reads is the model's id and then the display name beside
 * it (D79): a gateway's id is often an opaque alias while the name is the
 * model's own. resolveModelCopy (model-copy.ts) owns that order. It lives here
 * rather than beside the copy index because model-copy.ts is loaded by the
 * build in a Node sandbox, and this resolver reads the page's locale.
 *
 * `ctx` is the caller's context, used only to read the shell's locale.
 */
function modelDescription(ctx: HostContext, groupId: unknown, model: HostModelEntry): string {
  const pair = resolveModelCopy(modelCopy, groupId, model.id, model.name)
  const text = localized(pair, ctx, modelCopy === null ? undefined : modelCopy.fallback)
  if (text) return text
  return typeof model.description === 'string' ? model.description : ''
}

/** A provider heading and the box its rows live in; chunked lists keep the heading and mount visible rows on demand. */
export interface ProviderGroupShell {
  section: HTMLElement
  content: HTMLElement
}

/** Precomputed per-model metadata passed by chunked lists so brand resolution runs once per model. */
export interface ModelRowPrecomputed {
  brand?: string | null
}

export function createModelRows(options: {
  ctx: HostContext
  pickModel: (provider: string, modelId: string) => void
  subHoverIntent: ReturnType<typeof createHoverIntent>
  isSubOpen: () => boolean
  closeSub: () => void
  /** @param focusField - whether the press is the reader asking to look a model up. */
  openSub: (focusField?: boolean) => void
  /**
   * The row's own words, when a plugin owns the host's inline model label
   * (model-label.ts): a cell the picker's slot bridge fills, or null when no
   * contribution stands and the row keeps the skin's own label.
   */
  label?: (group: HostModelGroup, model: HostModelEntry, selected: boolean) => HTMLElement | null
  /**
   * Place the open cards again from their own size. A card anchored above its
   * trigger is laid out from its height, so the travel a fold starts has to be
   * followed frame by frame or the card grows down from a stale top.
   */
  reposition?: () => void
}) {
  const ctx = options.ctx
  const pickModel = options.pickModel
  const subHoverIntent = options.subHoverIntent
  const isSubOpen = options.isSubOpen
  const closeSub = options.closeSub
  const openSub = options.openSub

  /** Each group's controlled content gets an id unique within this picker's rows. */
  let providerGroupSerial = 0

  /** The caret after a provider's name: two strokes, down while open and right once folded. */
  const PROVIDER_CARET_SVG = '<svg viewBox="0 0 8 8" width="8" height="8" aria-hidden="true" focusable="false"><path d="M2 3l2 2 2-2" fill="none" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"/></svg>'

  /**
   * One provider's heading, its fold control and its models. The heading is the
   * rule the list already had — the name first, the divider running to the
   * right edge — with the caret after the name in the name's own ink. The fold
   * remembers the reader's last press per group; a group they have not pressed
   * starts from the `modelGroupsFolded` setting.
   */
  function buildProviderGroupShell(group: HostModelGroup, name: string, onToggle?: () => void): ProviderGroupShell {
    const section = buildElement('div', 'dsh-claude-model-group-section')
    const rule = buildElement('div', 'dsh-claude-model-rule')
    const content = buildElement('div', 'dsh-claude-model-group-models')
    content.id = `dsh-claude-model-provider-${providerGroupSerial++}`
    // A provider that needs no naming (the official source) keeps the bare
    // rule: there is no word for the reader to press.
    if (name !== '') {
      // A group the reader has pressed keeps that choice across cards and page
      // loads. Every other group follows the default fold setting.
      const open = readGroupExpanded(group.id) ?? !readPrefs().modelGroupsFolded
      const toggle = buildElement('button', 'dsh-claude-model-group-toggle')
      toggle.type = 'button'
      toggle.setAttribute('aria-expanded', String(open))
      toggle.setAttribute('aria-controls', content.id)
      content.hidden = !open
      toggle.appendChild(buildElement('span', 'dsh-claude-model-rule-name', name))
      const caret = buildElement('span', 'dsh-claude-model-group-caret')
      caret.innerHTML = PROVIDER_CARET_SVG
      toggle.appendChild(caret)
      toggle.addEventListener('click', (event) => {
        event.stopPropagation()
        // Save before changing the rows so the same choice also restores the
        // next card. The card takes the new height over transitions.dev's
        // "Card resize".
        const card = section.closest<HTMLElement>('.dsh-claude-model-popover')
        const large = card !== null && card.hasAttribute('data-large')
        const before = card !== null && !large ? card.getBoundingClientRect().height : 0
        const shown = toggle.getAttribute('aria-expanded') !== 'true'
        writeGroupExpanded(group.id, shown)
        toggle.setAttribute('aria-expanded', String(shown))
        content.hidden = !shown
        onToggle?.()
        if (card !== null && !large) travelCardHeight(card, before, options.reposition)
      })
      rule.appendChild(toggle)
    }
    section.appendChild(rule)
    section.appendChild(content)
    return { section, content }
  }

  function buildProviderGroup(group: HostModelGroup, models: HostModelEntry[], name: string, current: { group: HostModelGroup, model: HostModelEntry } | null, withDescription: boolean) {
    const shell = buildProviderGroupShell(group, name)
    for (const model of models) {
      const selected = current !== null && current.group.id === group.id && current.model.id === model.id
      shell.content.appendChild(buildModelOption(group, model, selected, withDescription))
    }
    return shell.section
  }

  /**
   * One model row, the skeleton every level builds from: brand mark, name, an
   * optional description line and a check when the model is in force.
   * `provider` names the row's provider beside the model's name, for a row that
   * stands under no provider rule (the recent rows).
   */
  function buildModelOption(group: HostModelGroup, model: HostModelEntry, selected: boolean, withDescription: boolean, precomputed?: ModelRowPrecomputed, provider = '') {
    // The shared row skeleton; the copy block keeps its own class, and
    // the vendor typography rides on the label inside it.
    const built = buildPopoverItem({ className: 'dsh-claude-model-option', role: 'menuitemradio', textClass: 'dsh-claude-model-copy', check: true })
    const item = built.row
    item.setAttribute('aria-checked', selected ? 'true' : 'false')
    const brand = precomputed && precomputed.brand !== undefined ? precomputed.brand : modelBrand(model.id, model.name)
    const copy = built.text
    // A model the host names with an empty string still reads as itself: the
    // row is picked by that id, and the same string names the row.
    const name = model.name || model.id
    // The row is addressed by the model's display name, whatever its label
    // draws: a vendor lockup puts art where the name's own word stood, and the
    // description line and the release tag trail the name inside this row, so
    // the row's own contents spell neither of the two.
    item.setAttribute('aria-label', name)
    const line = buildElement('span', 'dsh-claude-model-line')
    // A plugin may own the row's words: the host's inline model label replaces
    // both the model's name and its catalog badge (receiving `model.badge` in
    // its owner props), while the vendor lockup stays beside it.
    const claimed = options.label === undefined ? null : options.label(group, model, selected)
    line.appendChild(claimed === null
      ? buildModelLabel(name, brand)
      : buildClaimedModelLabel(name, brand, claimed))
    const tag = claimed === null ? releaseTag(model, ctx) : null
    if (tag !== null) line.appendChild(buildElement('span', 'dsh-claude-model-tag', tag))
    if (provider !== '') line.appendChild(buildElement('span', 'dsh-claude-model-provider', provider))
    copy.appendChild(line)
    // The description belongs to level 1 only: that list is the official
    // catalog, short enough that the line is what tells the models apart,
    // while "More models" is every provider's full catalog and reads better
    // as names alone. One line, in the shell's language — the copy document is
    // localized rather than stacked, so a row never carries two languages. The
    // line has its own switch under the picker's settings row, and a row built
    // without it is the same row with the copy block left as the name alone.
    // A row the brand table does not claim keeps only its name (a
    // subtitle without a mark reads as half a row). The rule waits for the
    // table itself: before the copy document arrives no model is claimed, and
    // stripping every line then would throw away what the catalog says.
    const describes = modelCopy === null || brand !== null
    const desc = describes && withDescription && readPrefs().modelDescriptions !== false ? modelDescription(ctx, group.id, model) : ''
    if (desc) {
      item.classList.add('dsh-claude-model-described')
      copy.appendChild(buildElement('span', 'dsh-claude-model-desc', desc))
    }
    built.check!.innerHTML = selected ? POPOVER_CHECK_SVG : ''
    item.addEventListener('click', (e: MouseEvent) => {
      e.stopPropagation()
      pickModel(group.id, model.id)
    })
    return item
  }

  /**
   * One recently used model: the recent rows stand in recency order under no
   * provider rule, so each names its own provider beside the model's name.
   */
  function buildRecentOption(group: HostModelGroup, model: HostModelEntry, selected: boolean, onRemove: () => void) {
    const row = buildElement('div', 'dsh-claude-model-recent')
    const provider = modelGroupName(group.id, group.name)
    const remove = buildElement('button', 'dsh-claude-model-remove', '×')
    remove.type = 'button'
    remove.setAttribute('role', 'menuitem')
    remove.setAttribute('aria-label', copy('removeRecent', { model: model.name || model.id, provider: provider || group.id }))
    remove.addEventListener('click', event => {
      event.stopPropagation()
      onRemove()
    })
    row.append(buildModelOption(group, model, selected, true, undefined, provider), remove)
    return row
  }

  /** The More-models row: label + chevron, hover opens the second level. */
  function buildModelCell(label: string) {
    const cell = buildElement('button', 'dsh-claude-model-cell')
    cell.type = 'button'
    cell.setAttribute('role', 'menuitem')
    cell.appendChild(buildElement('span', 'dsh-claude-model-cell-label', label))
    const chevron = buildElement('span', 'dsh-claude-model-cell-chevron')
    chevron.innerHTML = MODEL_CHEVRON_SVG
    cell.appendChild(chevron)
    cell.addEventListener('mouseenter', () => {
      if (readPrefs().autoPopover === AUTO_POPOVER_ALL) subHoverIntent.scheduleOpen()
    })
    cell.addEventListener('mouseleave', () => {
      // A pointer that only crossed the cell must not drill in behind it.
      subHoverIntent.cancel()
    })
    cell.addEventListener('click', e => {
      e.stopPropagation()
      if (isSubOpen()) closeSub()
      else openSub(true)
    })
    return cell
  }

  /** The providers level 1 lists below the recent models (level-one.ts): the chosen quick providers. */
  function levelOneSections(groups: HostModelGroup[]) {
    return selectLevelOneSections(groups, readPrefs().quickProviders)
  }

  /**
   * The provider groups level 1 does NOT show — which is exactly what level 2
   * is for. Repeating a provider across the two cards made the same models
   * appear twice, one card apart.
   *
   * Only a GROUP counts as shown. A recent row carries one model; hiding its
   * provider's remaining models behind it would strand them.
   */
  function remainingGroups(groups: HostModelGroup[], sections: HostModelGroup[]) {
    const shown: Record<string, boolean> = {}
    for (let i = 0; i < sections.length; i++) shown[sections[i].id] = true
    const out: HostModelGroup[] = []
    for (let g = 0; g < groups.length; g++) {
      if (groups[g].models.length === 0 || shown[groups[g].id] === true) continue
      out.push(groups[g])
    }
    return out
  }

  return {
    buildProviderGroupShell,
    buildProviderGroup,
    buildModelOption,
    buildRecentOption,
    buildModelCell,
    levelOneSections,
    remainingGroups,
  }
}
