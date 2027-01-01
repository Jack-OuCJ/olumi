import * as React from 'react'
import { SETTINGS_SCROLLER_ATTR, USERNAME_MAX } from '../../constants'
import { loadModelCopy, onModelCopyLoaded } from '../../shared/model-copy'
import { adoptSettingsForm, prefsFromForm, readPrefs, savePrefs, subscribePrefs, subscribePrefWrites } from '../../core/prefs'
import { hostSettingsNavigation, hostSlots } from '../../../../engine/src/host.ts'
import { createSettingsControls, headerAside, matchesSettings, tabRows } from './settings-controls'
import { createNavigation, type Navigation } from './settings-navigation'
import { createSettingsAppearanceTab } from './settings-tab-appearance'
import { createSettingsComposerTab } from './settings-tab-composer'
import { createSettingsConversationTab } from './settings-tab-conversation'
import { createSettingsGeneralTab } from './settings-tab-general'
import { createSettingsMotionTab } from './settings-tab-motion'
import { createSettingsSidebarTab } from './settings-tab-sidebar'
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

/**
 * The quick-provider popover (packages/client/src/features/settings/quick-providers.ts). The settings
 * row is React-rendered while that card is imperative, so the row reaches the
 * popover through this handle. The handle is read through the live registry
 * (D76) rather than kept: a page yielded to another owner takes the
 * quick-provider install down and brings a fresh one back, while this page's
 * section stays mounted, and a stored handle would drive the dead one.
 */
let quickProviderHandle: (() => QuickProvidersHandle | null) | null = null

const SETTINGS_CONTENT_SLOT = 'olumi.settings.content'

/** Category order is shared by the navigation, standalone page and search. */
export const SETTINGS_TABS: SettingsTab[] = [
  createSettingsGeneralTab(),
  createSettingsAppearanceTab(),
  createSettingsConversationTab(),
  createSettingsComposerTab(),
  createSettingsSidebarTab(),
  createSettingsMotionTab(),
]
export const SETTINGS_CONTROLS = createSettingsControls()

const SettingsNavigation = createNavigation(SETTINGS_TABS)

interface SectionProps {
  close?: () => void
  children?: React.ReactNode
  navigation?: Navigation
  resident?: { id: string; label: string; description: string; group?: string; render(): React.ReactNode }[]
}

/** An unconfirmed Host snapshot must never replace the basic editor with defaults. */
export function ClaudeStyleSettingsSection(props: SectionProps) {
  const ready = React.useSyncExternalStore(subscribePrefs, prefsFromForm)
  return ready ? React.createElement(SettingsTabs, props) : props.children
}

function SettingsTabs({ close, navigation, resident }: SectionProps) {
  const state = React.useState(readPrefs())
  const prefs = state[0]
  const setPrefs = state[1]
  type NameEdit = { before: string; sent?: string; accepted?: string; waiting?: boolean }
  type Edit = {
    patch: Partial<Prefs>
    query: string
    nameEdit?: NameEdit
    confirmed: Map<keyof Prefs, { value: unknown }>
    rejectedAt?: Prefs
    conflict?: boolean
  }
  const edits = React.useRef(new Map<keyof Prefs, Edit>())
  const usernameState = React.useState(prefs.username)
  const username = usernameState[0]
  const setUsername = usernameState[1]
  // The Plugins page can also display the section independently of the settings panel.
  const [standalone, setStandalone] = React.useState<SettingsTabId>(SETTINGS_TABS[0].id)
  const activeTab = navigation ? navigation.category : standalone
  const query = navigation?.query.trim() ?? ''
  const usernameTimer = React.useRef<number | null>(null)
  const usernameDraft = React.useRef(prefs.username)
  // Enter/blur ends an edit even if its Host request is still pending.
  const usernameEdit = React.useRef<NameEdit | null>(null)
  /** Whether the input method is mid-composition: the field's text is not settled until it ends. */
  const usernameComposing = React.useRef(false)

  const quickTrigger = React.useRef<HTMLButtonElement>(null)
  const pageRef = React.useRef<HTMLDivElement>(null)
  /** Show one username in the field, keeping the draft beside it: the two are the same text here. */
  const adoptUsername = (value: string) => {
    usernameDraft.current = value
    setUsername(value)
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
    return () => {
      scroller.removeAttribute(SETTINGS_SCROLLER_ATTR)
    }
  }, [])

  // The skin's own apply-side writes land here too (a reload, a conflict
  // re-read), so the page never drifts from what the document says.
  React.useEffect(() => {
    let alive = true
    // A separate editor (font stack, palette manager) owns its own errors.
    // Retire the previous gesture by identity, even when values are equal.
    const stopWrites = subscribePrefWrites(patch => {
      let replaced = false
      for (const [key, edit] of edits.current) {
        if (edit.patch !== patch && Object.hasOwn(patch, key)) {
          edits.current.delete(key)
          replaced = true
        }
      }
      if (replaced) setPrefs(withCandidates(readPrefs()))
    })
    const unsubscribe = subscribePrefs(next => {
      if (!alive) return
      // The font picker and palette manager publish through the same form.
      // A newer value for the field invalidates its previous failed action.
      for (const [key, edit] of edits.current) {
        if (edit.rejectedAt && JSON.stringify(edit.rejectedAt[key]) !== JSON.stringify(next[key])) edits.current.delete(key)
      }
      setPrefs(withCandidates(next))
      // A save that settles while the reader is still typing carries the value
      // from before their next keystroke. Writing it back would end an open
      // composition and duplicate the text, so the field keeps its own text
      // until the edit commits.
      if (!usernameEdit.current && !usernameComposing.current && !edits.current.has('username')) adoptUsername(next.username)
    })
    const unsubscribeCopy = onModelCopyLoaded(() => {
      if (alive) setPrefs(p => Object.assign({}, p))
    })
    return () => {
      alive = false
      stopWrites()
      edits.current.clear()
      quickProviderHandle?.()?.close?.()
      closeTypefacePopover()
      closePaletteManager()
      unsubscribe()
      if (unsubscribeCopy) unsubscribeCopy()
      if (usernameTimer.current) clearTimeout(usernameTimer.current)
    }
  }, [])

  function withCandidates(next: Prefs) {
    const result = { ...next }
    for (const [key, edit] of edits.current) if (!edit.conflict) Object.assign(result, { [key]: edit.patch[key] })
    return result
  }

  // Keep each unsaved gesture over the authoritative snapshot. The host serializes
  // mutations; an older acknowledgement cannot retire a newer edit of that field.
  async function write(patch: Partial<Prefs>, nameEdit?: NameEdit) {
    const keys = Object.keys(patch) as (keyof Prefs)[]
    const initial = readPrefs()
    const edit: Edit = { patch, query: query.toLowerCase(), nameEdit, confirmed: new Map() }
    for (const key of keys) {
      // A burst shares only its last acknowledged value for each field. The
      // serial queue can accept A after B has already replaced it on screen.
      const previous = edits.current.get(key)
      const prior = previous?.rejectedAt ? undefined : previous?.confirmed.get(key)
      edit.confirmed.set(key, prior ?? { value: initial[key] })
      edits.current.set(key, edit)
    }
    setPrefs(withCandidates(initial))
    const result = await savePrefs(patch)
    if (result !== null) {
      for (const [key, confirmed] of edit.confirmed) confirmed.value = patch[key]
      if (nameEdit && patch.username !== undefined) nameEdit.accepted = patch.username
    }
    if (!keys.some(key => edits.current.get(key) === edit)) return result
    if (result === null) {
      const recovered = readPrefs()
      edit.rejectedAt = recovered
      edit.conflict = keys.some(key => edits.current.get(key) === edit && JSON.stringify(edit.confirmed.get(key)?.value) !== JSON.stringify(recovered[key]))
      if (edit.conflict && patch.username !== undefined && !usernameComposing.current &&
        (!usernameEdit.current || (usernameEdit.current === nameEdit && heldUsername(usernameDraft.current) === patch.username))) {
        clearUsernameTimer()
        usernameEdit.current = null
        adoptUsername(recovered.username)
      }
    } else {
      for (const key of keys) if (edits.current.get(key) === edit) edits.current.delete(key)
    }
    setPrefs(withCandidates(readPrefs()))
    // A previous Enter may have settled during the next edit. Only a
    // confirmed value can become the cancellation target of that edit.
    const next = usernameEdit.current
    if (patch.username !== undefined && next && next !== nameEdit && next.sent === undefined) {
      next.before = readPrefs().username
      if (next.waiting && !usernameComposing.current) saveUsernameNow(usernameDraft.current)
    }
    return result
  }

  function feedback(field: keyof Prefs) {
    const edit = edits.current.get(field)
    if (!edit?.rejectedAt) return null
    const fields = [...edits.current].filter(([, owner]) => edit === owner).map(([key]) => key)
    if (field !== fields[0]) return null
    return React.createElement('div', { key: `retry-${field}`, role: 'alert', className: 'dsh-claude-settings-error' },
      copy(edit.conflict ? 'changedElsewhere' : 'unavailable'), !edit.conflict && React.createElement('button', {
        type: 'button', onClick: () => {
          if (edits.current.get(field) === edit) void write(Object.fromEntries(fields.map(key => [key, edit.patch[key]])))
        },
      }, copy('retry')))
  }

  /** What the store can hold of the field's text: no surrounding space, and within the limit. */
  const heldUsername = (value: string) => value.trim().slice(0, USERNAME_MAX)

  const clearUsernameTimer = () => {
    if (usernameEdit.current) usernameEdit.current.waiting = false
    if (usernameTimer.current) {
      clearTimeout(usernameTimer.current)
      usernameTimer.current = null
    }
  }

  const saveUsernameNow = (value: string) => {
    const session = usernameEdit.current
    const next = heldUsername(value)
    if (!session || session.sent === next) return
    if (next === readPrefs().username && !edits.current.has('username')) return
    session.sent = next
    void write({ username: next }, session)
  }

  const queueUsernameSave = (value: string) => {
    clearUsernameTimer()
    usernameTimer.current = window.setTimeout(() => {
      usernameTimer.current = null
      const previous = edits.current.get('username')
      if (previous && !previous.rejectedAt && usernameEdit.current && previous.nameEdit !== usernameEdit.current) {
        usernameEdit.current.waiting = true
        return
      }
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
    if (!usernameEdit.current) return
    usernameComposing.current = false
    adoptUsername(heldUsername(usernameDraft.current))
    saveUsernameNow(usernameDraft.current)
    usernameEdit.current = null
    // A settled autosave no longer owns the field once focus leaves it.
    if (!edits.current.has('username')) adoptUsername(readPrefs().username)
  }

  /** Cancel this edit's autosave, never a previous Enter that is still settling. */
  const discardUsername = () => {
    clearUsernameTimer()
    const session = usernameEdit.current
    if (!session) return
    usernameEdit.current = null
    usernameComposing.current = false
    const last = edits.current.get('username')
    const current = readPrefs().username
    if (last && !last.rejectedAt && last.nameEdit !== session) {
      adoptUsername(last.patch.username ?? current)
    } else if ((last && !last.rejectedAt) || (current === session.accepted && current !== session.before)) {
      adoptUsername(session.before)
      void write({ username: session.before })
    } else {
      adoptUsername(current)
      edits.current.delete('username')
      setPrefs(withCandidates(readPrefs()))
    }
  }

  const view: SettingsView = {
    close,
    pending: field => edits.current.has(field) && !edits.current.get(field)?.rejectedAt,
    editingResult: field => edits.current.get(field)?.query === query.toLowerCase(),
    feedback,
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
        usernameEdit.current ??= { before: readPrefs().username }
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
        if (!usernameEdit.current) return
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
          if (usernameEdit.current) { e.preventDefault(); discardUsername() }
          if (e.currentTarget && e.currentTarget.blur) e.currentTarget.blur()
        }
      },
    },
  }
  const tab = SETTINGS_TABS.find(item => item.id === activeTab) ?? SETTINGS_TABS[0]
  const general = SETTINGS_TABS[0].label()
  const extras = tab.id === 'general' || query ? resident?.filter(row =>
    matchesSettings(query, [general, row.group ?? (row.id === 'theme' ? copy('groupBasics') : ''), row.label], row.description)) ?? [] : []
  const theme = extras.find(row => row.id === 'theme')
  const nodes = (query ? SETTINGS_TABS : [tab]).flatMap(item => tabRows(item, view, query,
    item.id === 'general' && theme ? React.createElement('div', { key: theme.id, 'data-settings-resident': '' }, theme.render()) : null))
  for (const row of extras) {
    if (row === theme) continue
    if (row.group) nodes.push(React.createElement('div', { key: `group-${row.id}`, className: 'dsh-claude-settings-group', role: 'heading', 'aria-level': 3 },
      query ? `${general} · ${row.group}` : row.group))
    nodes.push(React.createElement('div', { key: row.id, 'data-settings-resident': '' }, row.render()))
  }
  if (query && navigation) {
    const links = navigation.rows.filter(row => row.id !== 'olumi-ui' && matchesSettings(query, [row.label]))
    if (links.length) nodes.push(React.createElement('div', { key: 'sections', className: 'dsh-claude-settings-group', role: 'heading', 'aria-level': 3 }, copy('sections')))
    for (const row of links) nodes.push(React.createElement('button', { key: `link-${row.id}`, type: 'button', 'data-settings-link': '', onClick: () => navigation.select(row.id) }, row.label))
    if (!nodes.length) nodes.push(React.createElement('div', { key: 'empty', role: 'status' }, copy('noMatches'),
      React.createElement('button', { type: 'button', 'data-settings-link': '', onClick: navigation.clear }, copy('clearSearch'))))
  }
  return React.createElement('div', { ref: pageRef, className: 'dsh-claude-settings' },
    !navigation && React.createElement('select', {
      'aria-label': copy('category'), value: tab.id,
      onChange: (event: React.ChangeEvent<HTMLSelectElement>) => setStandalone(event.currentTarget.value as SettingsTabId),
    }, SETTINGS_TABS.map(item => React.createElement('option', { key: item.id, value: item.id }, item.label()))),
    React.createElement('div', { className: 'dsh-claude-settings-pages' },
      React.createElement('fieldset', { className: 'dsh-claude-settings-rows' }, nodes)))
}

/** The presentation enhances one resident entry only while its form is ready. */
export function install(ctx: HostContext, ui: FeatureUi<typeof manifest>) {
  loadModelCopy()
  // The flip's transition suppression rides this page: both exist exactly
  // while this theme paints the page (D74).
  const stopThemeFlip = installThemeFlip()
  // The settings services are up by now even when they were not at apply
  // time, so retry the official-form binding before choosing a seat. It is
  // idempotent.
  adoptSettingsForm(ctx)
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
      /** Open directly so the modal restores the editor rather than the account menu. */
      onKey(e: KeyboardEvent) {
        if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey) || e.key !== ',') return
        if (document.querySelector('[aria-modal="true"]')) return
        const navigation = hostSettingsNavigation(ctx)
        if (!navigation) return
        e.preventDefault()
        navigation.open()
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
    scope.effect(() => slots.inject(SETTINGS_CONTENT_SLOT, () => {
      const remove = slots.register({ name: SETTINGS_CONTENT_SLOT, id: 'olumi-ui' }, ClaudeStyleSettingsSection)
      let release: (() => void) | undefined
      const syncNavigation = () => {
        if (prefsFromForm()) {
          release ??= slots.inject('settings.navigation', () => slots.register({ name: 'settings.navigation' }, SettingsNavigation))
        } else {
          release?.()
          release = undefined
        }
      }
      syncNavigation()
      const unsubscribe = subscribePrefs(syncNavigation)
      return () => { unsubscribe(); release?.(); remove() }
    }), 'olumi-ui: appearance settings')
  })
  return () => {
    stopThemeFlip()
    closePaletteManager()
    setTypefacePopoverWake(null)
    closeTypefacePopover()
    if (ui && ui.settingsNav) {
      delete ui.settingsNav
    }
    quickProviderHandle = null
    if (fiber && typeof fiber.dispose === 'function') fiber.dispose()
  }
}
