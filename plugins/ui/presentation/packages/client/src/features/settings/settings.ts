import * as React from 'react'
import { SETTINGS_SCROLLER_ATTR, SETTINGS_SECTION_SLOT, USERNAME_MAX } from '../../constants'
import { SEGMENT_CLASS } from '../../shared/segment-control'
import { loadModelCopy, onModelCopyLoaded } from '../../shared/model-copy'
import { createHostAccountMenu } from '../../shared/host-account-menu'
import { adoptSettingsForm, motionReduced, readPrefs, savePrefs, subscribePrefs } from '../../core/prefs'
import { hostSlots } from '../../../../engine/src/host.ts'
import { motionMs } from '../../shared/motion'
import { createSettingsControls, headerAside, tabRows } from './settings-controls'
import { ClaudeStyleSegmentGroup } from '../../shared/segment-group'
import { createSettingsAppearanceTab } from './settings-tab-appearance'
import { createSettingsComposerTab } from './settings-tab-composer'
import { createSettingsConversationTab } from './settings-tab-conversation'
import { createSettingsGeneralTab } from './settings-tab-general'
import { createSettingsMotionTab } from './settings-tab-motion'
import { createSettingsSidebarTab } from './settings-tab-sidebar'
import { settingsTabIcon } from './settings-tab-icons'
import { installThemeFlip } from './theme-flip'
import type { Prefs } from '../../constants'
import type { SettingsTabId } from '../../core/feature'
import type { HostContext } from '../../../../engine/src/host.ts'
import { closePaletteManager } from './palette-manager'
import { closeTypefacePopover, measureTypefacePopover, placeTypefacePopover, setTypefacePopoverWake } from './typeface-popover'
import type { FeatureUi } from '../../core/feature'
import type manifest from './settings.manifest'
import type { SettingsTab, SettingsView } from './settings-controls'
import type { QuickProvidersHandle } from './quick-providers'
import { copy } from './copy'

/** Pause after the last keystroke before the username is written to the settings store. */
const USERNAME_SAVE_DEBOUNCE_MS = 600
/** On the open tab's rows: the way it arrived, which the stylesheet slides it in from. */
const PAGE_ENTER_ATTR = 'data-dsh-claude-page-enter'
/** On the still copy of the tab being replaced: the way it leaves. */
const PAGE_LEAVE_ATTR = 'data-dsh-claude-page-leave'

/** Which way a tab change reads along the strip. */
type PageDirection = 'forward' | 'back'

/**
 * The quick-provider popover (packages/client/src/features/settings/quick-providers.ts). The settings
 * row is React-rendered while that card is imperative, so the row reaches the
 * popover through this handle. The handle is read through the live registry
 * (D76) rather than kept: a page yielded to another owner takes the
 * quick-provider install down and brings a fresh one back, while this page's
 * section stays mounted, and a stored handle would drive the dead one.
 */
let quickProviderHandle: (() => QuickProvidersHandle | null) | null = null

export const SETTINGS_SECTION_ID = 'olumi-appearance'

/** The page's tabs, in strip order, and the controls their rows are built from. */
export const SETTINGS_TABS: SettingsTab[] = [
  createSettingsGeneralTab(),
  createSettingsAppearanceTab(),
  createSettingsConversationTab(),
  createSettingsComposerTab(),
  createSettingsSidebarTab(),
  createSettingsMotionTab(),
]
export const SETTINGS_CONTROLS = createSettingsControls()

/** The strip that picks the open tab: a segmented control with tab semantics. */
export function ClaudeStyleSettingsTabStrip(props: { active: SettingsTabId, onPick(id: SettingsTabId): void }) {
  const buttons = SETTINGS_TABS.map(tab => React.createElement(
    'button',
    {
      key: tab.id,
      type: 'button',
      role: 'tab',
      className: SEGMENT_CLASS,
      'data-active': tab.id === props.active ? '' : undefined,
      'aria-selected': tab.id === props.active ? 'true' : 'false',
      onClick() { if (tab.id !== props.active) props.onPick(tab.id) },
    },
    settingsTabIcon(tab.id),
    tab.label(),
  ))
  return React.createElement(
    'div',
    { className: 'dsh-claude-settings-strip' },
    React.createElement(ClaudeStyleSegmentGroup, { role: 'tablist', className: 'dsh-claude-settings-tabs' }, buttons),
  )
}

/**
 * A still copy of a tab's rows for its leaving slide, holding only the rows
 * the reader can see. A whole tab is hundreds of elements, and a copy of all
 * of them is styled and laid out in the very frame the next tab renders in;
 * the rows below the fold or above it are never seen leaving.
 *
 * The copy starts one row before the first visible one, so a rule keyed to the
 * row before (the notice's `+` rule) still reads as it did, and a spacer of
 * the rows it leaves out puts that row where it stood; the spacer is also what
 * keeps the first copied row from taking the page's `:first-child` rule.
 *
 * @param rows - the tab's rows, laid out.
 * @param scroller - the container the page scrolls in; null leaves the window as the view.
 */
function stillOfVisibleRows(rows: HTMLElement, scroller: HTMLElement | null) {
  const still = rows.cloneNode(false) as HTMLElement
  const view = scroller === null ? null : scroller.getBoundingClientRect()
  const top = Math.max(view === null ? 0 : view.top, 0)
  const bottom = Math.min(view === null ? window.innerHeight : view.bottom, window.innerHeight)
  const children = [...rows.children]
  let from = children.findIndex(child => child.getBoundingClientRect().bottom > top)
  if (from === -1) return still
  from = Math.max(0, from - 1)
  const start = children[from]
  if (from > 0) {
    // The space the left-out rows took: the start row's border edge, less its
    // own top margin, which the copy keeps.
    const offset = start.getBoundingClientRect().top - rows.getBoundingClientRect().top - Number.parseFloat(getComputedStyle(start).marginTop)
    const spacer = document.createElement('div')
    spacer.style.height = `${offset}px`
    still.append(spacer)
  }
  for (let at = from; at < children.length; at += 1) {
    const child = children[at]
    if (at > from && child.getBoundingClientRect().top >= bottom) break
    still.append(child.cloneNode(true))
  }
  return still
}

export function ClaudeStyleSettingsSection(props: { close?: () => void }) {
  const state = React.useState(readPrefs())
  const prefs = state[0]
  const setPrefs = state[1]
  const errorState = React.useState<string | null>(null)
  const error = errorState[0]
  const setError = errorState[1]
  const usernameState = React.useState(prefs.username)
  const username = usernameState[0]
  const setUsername = usernameState[1]
  const tabState = React.useState(SETTINGS_TABS[0].id)
  const activeTab = tabState[0]
  const setActiveTab = tabState[1]
  /** Which way the open tab arrived, or null for the tab the page opened on. */
  const enterState = React.useState<PageDirection | null>(null)
  const usernameTimer = React.useRef<number | null>(null)
  const usernameDraft = React.useRef(prefs.username)
  /** Whether that text is an edit the store has not taken yet: while it is, nothing writes the field. */
  const usernameEdited = React.useRef(false)
  /** The username the store held when this edit began, which is what abandoning the edit goes back to. */
  const usernameBeforeEdit = React.useRef(prefs.username)
  /** Whether the input method is mid-composition: the field's text is not settled until it ends. */
  const usernameComposing = React.useRef(false)
  /** The write the field's text last asked for, which abandoning an edit has to wait for. */
  const usernameWritten = React.useRef<Promise<unknown> | null>(null)

  const quickTrigger = React.useRef<HTMLButtonElement>(null)
  const pageRef = React.useRef<HTMLDivElement>(null)
  const rowsRef = React.useRef<HTMLFieldSetElement>(null)
  const leavingRef = React.useRef<HTMLDivElement>(null)
  /** The host container the page scrolls in, found once the page is mounted; null outside one. */
  const scrollerRef = React.useRef<HTMLElement | null>(null)

  /** Show one username in the field, keeping the draft beside it: the two are the same text here. */
  const adoptUsername = (value: string) => {
    usernameDraft.current = value
    setUsername(value)
  }

  /**
   * Open another tab, sliding the pages the way the strip reads: a tab to the
   * right arrives from the right while the one it replaces leaves to the left,
   * and back again (transitions.dev's "Page side-by-side", MIT). The page that
   * leaves is a still copy of the rows the reader can see, laid over the new
   * one, out of the tab order and the accessibility tree, and gone once it has
   * played (settings.css).
   */
  const pickTab = (next: SettingsTabId) => {
    const direction: PageDirection = SETTINGS_TABS.findIndex(item => item.id === next) > SETTINGS_TABS.findIndex(item => item.id === activeTab) ? 'forward' : 'back'
    const rows = rowsRef.current
    const holder = leavingRef.current
    if (rows !== null && holder !== null && !motionReduced()) {
      const still = stillOfVisibleRows(rows, scrollerRef.current)
      still.removeAttribute('role')
      still.removeAttribute(PAGE_ENTER_ATTR)
      still.setAttribute('aria-hidden', 'true')
      still.setAttribute('inert', '')
      still.setAttribute(PAGE_LEAVE_ATTR, direction)
      holder.replaceChildren(still)
      window.setTimeout(() => still.remove(), motionMs('--dsh-claude-duration-open'))
    }
    enterState[1](direction)
    setActiveTab(next)
  }

  // The host scrolls the page in a container of its own (the settings
  // dialog's options column, the plugin page). Mark the nearest scrolling
  // ancestor while the page is mounted so the stylesheet keeps the
  // scrollbar's room there: switching to a tab short enough to need no
  // scrollbar then leaves the layout where it was.
  React.useLayoutEffect(() => {
    let scroller = pageRef.current === null ? null : pageRef.current.parentElement
    while (scroller !== null && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    if (scroller === null) return undefined
    scroller.setAttribute(SETTINGS_SCROLLER_ATTR, '')
    scrollerRef.current = scroller
    return () => {
      scroller.removeAttribute(SETTINGS_SCROLLER_ATTR)
      scrollerRef.current = null
    }
  }, [])

  // The skin's own apply-side writes land here too (a reload, a conflict
  // re-read), so the page never drifts from what the document says.
  React.useEffect(() => {
    let alive = true
    const unsubscribe = subscribePrefs(next => {
      if (!alive) return
      setPrefs(next)
      // A save that settles while the reader is still typing carries the value
      // from before their next keystroke. Writing it back would end an open
      // composition and duplicate the text, so the field keeps its own text
      // until the edit commits.
      if (!usernameEdited.current && !usernameComposing.current) adoptUsername(next.username)
    })
    const unsubscribeCopy = onModelCopyLoaded(() => {
      if (alive) setPrefs(p => Object.assign({}, p))
    })
    return () => {
      alive = false
      unsubscribe()
      if (unsubscribeCopy) unsubscribeCopy()
      if (usernameTimer.current) clearTimeout(usernameTimer.current)
    }
  }, [])

  /**
   * Apply one change. The control flips immediately and the host write
   * follows; a refusal re-reads the authoritative value and says so.
   */
  const write = (patch: Partial<Prefs>) => {
    setError(null)
    setPrefs(Object.assign({}, prefs, patch))
    savePrefs(patch).then(result => {
      if (result === null) setError(copy('unavailable'))
    })
  }

  /** What the store can hold of the field's text: no surrounding space, and within the limit. */
  const heldUsername = (value: string) => value.trim().slice(0, USERNAME_MAX)

  const clearUsernameTimer = () => {
    if (usernameTimer.current) {
      clearTimeout(usernameTimer.current)
      usernameTimer.current = null
    }
  }

  const saveUsernameNow = (value: string) => {
    const next = heldUsername(value)
    if (next === readPrefs().username) return Promise.resolve(null)
    setError(null)
    setPrefs(Object.assign({}, readPrefs(), { username: next }))
    const written = savePrefs({ username: next }).then(result => {
      if (result === null) setError(copy('unavailable'))
      return result
    })
    usernameWritten.current = written
    return written
  }

  const queueUsernameSave = (value: string) => {
    clearUsernameTimer()
    usernameTimer.current = window.setTimeout(() => {
      usernameTimer.current = null
      saveUsernameNow(value)
    }, USERNAME_SAVE_DEBOUNCE_MS)
  }

  /**
   * Submit the field's text. The edit stops being the reader's here, so a
   * store answer may reach the field again; the text itself is held to what the
   * store can take, which is what the field shows once the answer lands.
   */
  const commitUsername = () => {
    clearUsernameTimer()
    // An edit already given up, or none at all, has nothing to submit.
    if (!usernameEdited.current && !usernameComposing.current) return
    usernameEdited.current = false
    usernameComposing.current = false
    adoptUsername(heldUsername(usernameDraft.current))
    saveUsernameNow(usernameDraft.current)
  }

  /** Give the field back the text the edit began from, and the store with it. */
  const discardUsername = () => {
    clearUsernameTimer()
    usernameEdited.current = false
    usernameComposing.current = false
    // The autosave in hand may already have carried the edit through, so the
    // username it replaced goes back once that write has settled: a write sent
    // while another is in flight is fenced off by the host and would be lost.
    // It goes back only while the store still holds the dropped text, so an
    // edit the reader has begun since is not written over.
    const before = usernameBeforeEdit.current
    const dropped = heldUsername(usernameDraft.current)
    const written = usernameWritten.current
    adoptUsername(before)
    if (written !== null) {
      written.then(() => {
        if (readPrefs().username === dropped) saveUsernameNow(before)
      })
    }
  }

  const view: SettingsView = {
    close: props.close,
    prefs,
    write,
    controls: SETTINGS_CONTROLS,
    aside: parent => headerAside(parent, view),
    quickTrigger,
    quickProviderApi: () => quickProviderHandle === null ? null : quickProviderHandle(),
    username: {
      value: username,
      onChange(e) {
        // The native flag is the browser's own answer: a compositionend that
        // never arrives must not leave the field saving half-composed text.
        usernameComposing.current = (e.nativeEvent as InputEvent).isComposing === true
        // The text the field showed before this edit began is what abandoning
        // it goes back to, and the draft still holds it on the first keystroke.
        if (!usernameEdited.current) usernameBeforeEdit.current = usernameDraft.current
        usernameEdited.current = true
        usernameDraft.current = e.currentTarget.value
        setUsername(e.currentTarget.value)
        if (!usernameComposing.current) queueUsernameSave(e.currentTarget.value)
      },
      onCompositionStart() {
        // Nothing is saved while the input method holds the text, and the save
        // queued before it began carries a value the reader has moved past.
        usernameComposing.current = true
        clearUsernameTimer()
      },
      onCompositionEnd(e) {
        usernameComposing.current = false
        if (!usernameEdited.current) return
        usernameDraft.current = e.currentTarget.value
        queueUsernameSave(e.currentTarget.value)
      },
      onBlur: commitUsername,
      onKeyDown(e) {
        if (usernameComposing.current || e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return
        if (e.key === 'Enter') {
          e.preventDefault()
          commitUsername()
          if (e.currentTarget && e.currentTarget.blur) e.currentTarget.blur()
        } else if (e.key === 'Escape') {
          if (usernameEdited.current) discardUsername()
          if (e.currentTarget && e.currentTarget.blur) e.currentTarget.blur()
        }
      },
    },
  }
  // activeTab only ever holds an id from SETTINGS_TABS.
  const tab = SETTINGS_TABS.find(item => item.id === activeTab)!

  return React.createElement(
    'div',
    { ref: pageRef, className: 'dsh-claude-settings' },
    React.createElement('div', { className: 'dsh-claude-settings-title' }, copy('title')),
    React.createElement(ClaudeStyleSettingsTabStrip, { active: activeTab, onPick: pickTab }),
    React.createElement(
      'div',
      { className: 'dsh-claude-settings-pages' },
      // The leaving page's holder renders no children of its own: the still
      // copy pickTab puts there is never one React has to reconcile.
      React.createElement('div', { ref: leavingRef, className: 'dsh-claude-settings-leaving' }),
      React.createElement('fieldset', { ref: rowsRef, className: 'dsh-claude-settings-rows', role: 'tabpanel', key: tab.id, [PAGE_ENTER_ATTR]: enterState[0] ?? undefined }, tabRows(tab, view)),
    ),
    error === null ? null : React.createElement('div', { className: 'dsh-claude-settings-error' }, error),
  )
}

/**
 * Register the settings section.
 *
 * Two waits are needed, and both are declarative rather than polling:
 *
 *   1. `ctx.inject(['slots'], …)` waits for the slot registry service. The
 *      renderer provides it, so reading `ctx.get('slots')` directly during
 *      `apply` could see nothing and silently drop the section.
 *   2. `slots.inject('settings.section', …)` waits for the slot *declaration*,
 *      which `dsh-client-ui-settings-general` publishes later. Registering
 *      eagerly instead would throw and fail the boot.
 */
export function install(ctx: HostContext, ui: FeatureUi<typeof manifest>) {
  loadModelCopy()
  // The flip's transition suppression rides this page: both exist exactly
  // while this theme paints the page (D74).
  const stopThemeFlip = installThemeFlip()
  // The settings services are up by now even when they were not at apply
  // time, so retry the official-form binding before choosing a seat. It is
  // idempotent.
  adoptSettingsForm(ctx)
  // The host's settings drive behind Ctrl+,: it presses the host's own entry,
  // which outlives the account area's switch, and it has no drawer to fold.
  const hostSettings = createHostAccountMenu({ close() {} })
  if (ui) {
    ui.settingsNav = {
      skipOnContentOnly: true,
      sync() {
        // The write half of the font popover's placement: its read ran in this
        // pass's measure phase, and a pass after a host change carries it by
        // the same two phases (typeface-popover.ts).
        placeTypefacePopover()
      },
      /** The font popover's read phase, before this pass's writes (D40). */
      measure() { measureTypefacePopover() },
      /** A page scroll or resize re-reads the anchor and the card before the write. */
      measureReposition() { measureTypefacePopover() },
      /** The viewport write phase, in the same frame as measureReposition. */
      reposition(reason) { if (reason !== 'composer') placeTypefacePopover() },
      /** Ctrl+, opens settings, and the key goes no further. It rides this
       * page rather than the account area, whose switch can take that away. */
      onKey(e: KeyboardEvent) {
        if (!(e.ctrlKey || e.metaKey) || e.key !== ',') return
        e.preventDefault()
        hostSettings.openSettings()
      },
    }
    quickProviderHandle = () => ui.quickProviders ?? null
    // The font popover's own size changes ask for a pass rather than writing
    // from the size callback; the handle's phases place it (typeface-popover.ts).
    setTypefacePopoverWake(() => { ui.schedule?.() })
  }
  if (typeof ctx.inject !== 'function') return stopThemeFlip
  const fiber = ctx.inject(['slots'], scope => {
    const slots = hostSlots(scope)
    if (slots === undefined || slots === null || typeof slots.inject !== 'function') return
    scope.effect(() => slots.inject(SETTINGS_SECTION_SLOT, () => slots.register(
      {
        name: SETTINGS_SECTION_SLOT,
        id: SETTINGS_SECTION_ID,
        order: 22,
        // A function, so the navigation entry localizes once the copy
        // document has arrived; the literal is the pre-fetch fallback.
        label() { return copy('title') },
      },
      ClaudeStyleSettingsSection,
    )), 'olumi-ui: appearance settings')
  })
  return () => {
    stopThemeFlip()
    closePaletteManager()
    setTypefacePopoverWake(null)
    closeTypefacePopover()
    hostSettings.stopSettingsDrive()
    if (ui && ui.settingsNav) {
      delete ui.settingsNav
    }
    quickProviderHandle = null
    if (fiber && typeof fiber.dispose === 'function') fiber.dispose()
  }
}
