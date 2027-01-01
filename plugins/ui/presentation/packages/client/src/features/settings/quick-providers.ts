import { MODEL_OFFICIAL_GROUP } from '../../shared/model-labels'
import { modelGroupName } from '../../shared/provider-name'
import { readPrefs } from '../../core/prefs'
import { buildElement } from '../../../../engine/src/dom.ts'
import { POPOVER_CHECK_SVG, buildPopoverItem, closeOtherPopovers, positionAnchoredPopover, registerPopover, setMenuPopoverOpen, unregisterPopover } from '../../shared/popover'
import type { HostContext } from '../../../../engine/src/host.ts'
import type { CloseReason, FeatureHandle } from '../../../../engine/src/scheduler.ts'
import type { FeatureUi } from '../../core/feature'
import type manifest from './quick-providers.manifest'
import type { CatalogProvider } from '../../shared/model-catalog'
import { copy } from './copy'

type QuickProvidersWrite = (next: string[]) => void
type QuickProvidersOptions = { selected: readonly string[]; last?: boolean }

/** The quick-provider picker's handle: the settings row opens and closes the card through it. */
export interface QuickProvidersHandle extends FeatureHandle {
  toggle(trigger: HTMLElement, write: QuickProvidersWrite, options?: QuickProvidersOptions): void
  /** A null selection detaches this trigger without dismissing a newer trigger's menu. */
  update(trigger: HTMLElement, selected: readonly string[] | null): void
  isOpen(): boolean
}

/**
 * The settings page's quick-provider picker — the providers whose models the
 * model picker's first level carries.
 *
 * It is the permission popover's design in multi-select form: the shared
 * popover card and rows (shared/popover.css), with the accent check marking
 * the chosen providers. It opens on click or keyboard activation and stays
 * open while rows are toggled.
 *
 * The card is appended to <body> rather than rendered inside the settings row:
 * a dialog clips and may transform its own subtree, so a `position: fixed`
 * card in there would be positioned against the dialog, not the viewport.
 */
export function install(_ctx: HostContext, ui: FeatureUi<typeof manifest>) {
  let card: HTMLElement | null = null
  let cardBody: HTMLElement | null = null
  let anchor: HTMLElement | null = null
  let onWrite: QuickProvidersWrite | null = null
  let providers: CatalogProvider[] = []
  let selected: readonly string[] = []
  let buttons: HTMLButtonElement[] = []
  let unsubscribe: (() => void) | null = null

  function close() {
    if (card !== null && card.parentElement) card.parentElement.removeChild(card)
    if (anchor !== null) anchor.setAttribute('aria-expanded', 'false')
    card = null
    cardBody = null
    anchor = null
    onWrite = null
    selected = []
    buttons = []
    document.removeEventListener('pointerdown', onOutsidePointerDown, true)
    document.removeEventListener('keydown', onKeyDown, true)
    if (unsubscribe !== null) {
      unsubscribe()
      unsubscribe = null
    }
  }

  function onOutsidePointerDown(e: PointerEvent) {
    if (card === null) return
    const target = e.target as Node | null
    if (card.contains(target)) return
    if (anchor !== null && anchor.contains(target)) return
    close()
  }

  function onKeyDown(e: KeyboardEvent) {
    if (!card || e.isComposing || e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey) return
    if (e.key !== 'Escape' && !card.contains(e.target as Node) && e.target !== anchor) return
    if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      const trigger = anchor
      close()
      trigger?.focus({ preventScroll: true })
      return
    }
    const index = buttons.findIndex(button => button === e.target)
    if (e.key === 'Enter' || e.key === ' ') {
      if (index < 0) return
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) buttons[index].click()
      return
    }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    e.stopPropagation()
    if (!buttons.length) return
    const next = e.key === 'ArrowDown' ? index + 1 : index <= 0 ? buttons.length - 1 : index - 1
    buttons[next % buttons.length].focus()
  }

  /** One provider: its name, how many models it offers, and a check when chosen. */
  function buildRow(provider: CatalogProvider, chosen: boolean, stale: boolean) {
    const built = buildPopoverItem({ role: 'menuitemcheckbox', badge: true, check: true })
    const row = built.row
    row.tabIndex = -1
    row.value = provider.id
    if (stale) row.classList.add('dsh-claude-popover-item-stale')
    row.setAttribute('aria-checked', chosen ? 'true' : 'false')
    built.text.textContent = modelGroupName(provider.id, provider.name)
    // badge and check were both asked for above.
    built.badge!.textContent = stale ? copy('quickRemoved') : String(provider.count)
    built.check!.innerHTML = chosen ? POPOVER_CHECK_SVG : ''
    row.addEventListener('click', e => {
      e.stopPropagation()
      if (!cardBody?.contains(row) || !onWrite) return
      const next = selected.slice()
      const at = next.indexOf(provider.id)
      if (at === -1) next.push(provider.id)
      else next.splice(at, 1)
      // Another press may arrive before React publishes the new page candidate.
      selected = next
      onWrite(next)
      renderBody()
    })
    return row
  }

  function renderBody() {
    if (cardBody === null) return
    const focused = buttons.find(button => button === document.activeElement)
    const refocus = !!focused || document.activeElement === card
    buttons = []
    // The official route is not a choice here: the preferences drop a stored
    // id for it, and its models reach the first level as recently used rows.
    // A provider that vanished from the catalog still appears, marked removed,
    // so it can be unchecked out of the stored list instead of lingering invisibly.
    const known = new Set<string>([MODEL_OFFICIAL_GROUP])
    for (const provider of providers) {
      if (known.has(provider.id)) continue
      known.add(provider.id)
      buttons.push(buildRow(provider, selected.includes(provider.id), false))
    }
    if (providers.length) {
      for (const id of selected) {
        if (!known.has(id)) buttons.push(buildRow({ id, name: id, count: 0 }, true, true))
      }
      cardBody.replaceChildren(...buttons)
    } else {
      cardBody.replaceChildren(buildElement('div', 'dsh-claude-popover-status', copy('quickLoading')))
    }
    if (refocus) {
      const target = buttons.find(button => button.value === focused?.value) ?? buttons[0] ?? card
      target?.focus({ preventScroll: true })
    }
  }

  function open(trigger: HTMLElement, write: QuickProvidersWrite, options?: QuickProvidersOptions) {
    closeOtherPopovers('quickProviders')
    anchor = trigger
    onWrite = write
    // Two-argument callers outside the page have no draft to supply.
    selected = options?.selected ?? readPrefs().quickProviders
    providers = typeof ui.model?.providers === 'function' ? ui.model.providers() : []
    const opened = buildElement('div', 'dsh-claude-popover-card dsh-claude-quick-popover')
    card = opened
    card.tabIndex = -1
    card.setAttribute('aria-label', copy('quickTitle'))
    setMenuPopoverOpen(card, true, trigger)
    cardBody = buildElement('div', 'dsh-claude-popover-body')
    card.appendChild(cardBody)
    // The catalog arrives after the card is up, and the picker's own switch
    // takes the handle away and installs a fresh one, so the follow is taken
    // per opening rather than once at install.
    if (typeof ui.model?.onProviders === 'function') {
      unsubscribe = ui.model.onProviders(list => {
        if (card !== opened) return
        providers = list
        renderBody()
      })
    }
    renderBody()
    document.body.appendChild(card)
    positionAnchoredPopover(trigger, card, { side: 'above', gap: 6, important: true })
    document.addEventListener('pointerdown', onOutsidePointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    const target = buttons[options?.last ? buttons.length - 1 : 0] ?? card
    target.focus({ preventScroll: true })
  }

  function toggle(trigger: HTMLElement, write: QuickProvidersWrite, options?: QuickProvidersOptions) {
    if (card === null) open(trigger, write, options)
    else close()
  }

  registerPopover('quickProviders', close)

  const handle: QuickProvidersHandle = {
    toggle,
    update(trigger, next) {
      if (anchor !== trigger) return
      if (next === null) return close()
      if (next.length === selected.length && next.every((id, index) => id === selected[index])) return
      selected = next
      renderBody()
    },
    /**
     * The card closes on composer focus (and when the settings page tears it
     * down, which calls this with no reason). Esc and an outside press are
     * NOT its dismiss routes, so those reasons are ignored.
     */
    close(reason?: CloseReason) {
      if (reason === 'escape' || reason === 'outside') return
      close()
    },
    isOpen() { return card !== null },
  }
  ui.quickProviders = handle
  return () => {
    close()
    unregisterPopover('quickProviders')
    delete ui.quickProviders
  }
}
