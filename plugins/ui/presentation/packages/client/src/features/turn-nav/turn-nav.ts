import { requestFrame } from '../../../../engine/src/frame.ts'
import { conversationColumn, conversationScroller, tailGap, USER_ROW_SELECTOR } from '../../../../engine/src/chat-dom.ts'
import { buildElement, createStamp } from '../../../../engine/src/dom.ts'
import { conversationSessionId, findChatTarget, findComposerInput, findConversationSession, hostSessions } from '../../../../engine/src/host.ts'
import type { HostContext } from '../../../../engine/src/host.ts'
import { POINTER_CLAIM_ATTR, QUIET_ATTR, TURN_NAV_POSITION_RIGHT_CENTER } from '../../constants'
import type { FeatureUi } from '../../core/feature'
import { createCopy } from '../../core/i18n'
import { readPrefs, subscribePrefs } from '../../core/prefs'
import { inPageBox } from '../../shared/page-zoom'
import { closeOtherPopovers, registerPopover, unregisterPopover } from '../../shared/popover'
import { createTurnNavHost } from '../../shared/turn-nav-host'
import type { TurnCurrentReading, TurnItem } from '../../shared/turn-nav-host'
import { createTurnNavJump } from './turn-nav-jump'
import COPY from './turn-nav.copy.json'
import type manifest from './turn-nav.manifest'

const copy = createCopy(COPY)
const POPOVER = 'turnNav'
const CLOSE_DELAY = 150

/** The native rail owns history and navigation. Previewing only scrolls the separate button strip. */
export function install(ctx: HostContext, ui: FeatureUi<typeof manifest>) {
  const host = createTurnNavHost(ctx)
  const jump = createTurnNavJump({ host, scheduleRefresh })
  const replaced = createStamp('data-dsh-claude-turn-nav-replaced')
  const slot = createStamp('data-dsh-claude-turn-nav-slot')
  const single = buildElement('div', 'dsh-claude-turn-single')
  const rail = buildElement('nav', 'dsh-claude-turn-rail')
  const card = buildElement('div', 'dsh-claude-popover-card dsh-claude-turn-nav')
  const go = buildElement('button', 'dsh-claude-turn-go')
  const prompt = buildElement('span', 'dsh-claude-turn-prompt')
  const response = buildElement('span', 'dsh-claude-turn-response')
  const historyHint = buildElement('span', 'dsh-claude-turn-hint')
  const save = buildElement('button', 'dsh-claude-turn-save')
  save.innerHTML = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M5.5 5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v16L12 16.5 5.5 21Z"/></svg>'
  go.type = save.type = 'button'
  go.tabIndex = save.tabIndex = -1
  go.append(prompt, response, historyHint)
  card.append(go, save)
  card.dataset.open = 'false'
  for (const element of [rail, card]) {
    element.setAttribute(QUIET_ATTR, '')
    element.setAttribute(POINTER_CLAIM_ATTR, '')
    element.addEventListener('pointerenter', cancelClose)
    element.addEventListener('pointerleave', event => {
      if (event.pointerType !== 'touch') deferClose()
    })
    element.addEventListener('focusout', event => {
      if (!owns(event.relatedTarget)) closeCard()
    })
  }

  const saved = new Set<string>()
  let sessionId = ''
  let items: TurnItem[] = []
  let buttons: HTMLButtonElement[] = []
  let current = -1
  let preview = -1
  let waitForMove = false
  let focusSave = false
  let reading: TurnCurrentReading | null = null
  let closeTimer: ReturnType<typeof setTimeout> | undefined
  let cancelFrame: (() => void) | undefined
  let cancelLayout: (() => void) | undefined
  let unsubscribe: (() => void) | undefined
  let copyChanged = true

  function owns(target: EventTarget | null) {
    return target instanceof Node && (rail.contains(target) || card.contains(target))
  }

  function bookmarkKey(item: TurnItem) {
    return JSON.stringify([sessionId, item.id])
  }

  function cancelClose() {
    clearTimeout(closeTimer)
    closeTimer = undefined
  }

  function deferClose() {
    cancelClose()
    closeTimer = setTimeout(closeCard, CLOSE_DELAY)
  }

  function tabStop(index: number) {
    const previous = rail.querySelector<HTMLButtonElement>('[tabindex="0"]')
    if (previous === buttons[index]) return
    if (previous) previous.tabIndex = -1
    if (buttons[index]) buttons[index].tabIndex = 0
  }

  function markPreview(index: number, active: boolean) {
    if (index < 0) return
    buttons[index]?.toggleAttribute('data-preview', active)
    buttons[index - 1]?.toggleAttribute('data-near', active)
    buttons[index + 1]?.toggleAttribute('data-near', active)
  }

  function hidePreview() {
    focusSave = false
    markPreview(preview, false)
    preview = -1
    card.dataset.open = 'false'
  }

  function closeCard() {
    cancelClose()
    hidePreview()
    if (!rail.isConnected) return
    if (!owns(document.activeElement)) tabStop(Math.max(0, current))
    if (!rail.contains(document.activeElement)) layout(true)
  }

  /** Measure in page pixels; moving the strip must never scroll a parent into view. */
  function layout(reveal = false) {
    cancelLayout?.()
    if (!rail.isConnected) return
    let offset: number | undefined
    let position: { center: number, width: number } | undefined
    let clipped = false
    let top = 0
    let maxScroll = 0
    cancelLayout = requestFrame({
      read() {
        const frame = rail.parentElement
        const index = preview >= 0 ? preview : current
        const button = buttons[index]
        if (!frame || !button) return
        const box = inPageBox(rail.getBoundingClientRect())
        const tick = inPageBox(button.getBoundingClientRect())
        const delta = tick.top - box.top
        maxScroll = rail.scrollHeight - rail.clientHeight
        top = rail.scrollTop
        // Keep the reading position clear of the faded ends without moving the transcript.
        const center = (box.height - tick.height) / 2
        const inset = Math.min(24, Math.max(0, center))
        const above = top > 0.5 && delta < inset - 0.5
        const below = maxScroll - top > 0.5 && delta + tick.height > box.height - inset + 0.5
        if (reveal && (above || below)) {
          offset = Math.max(0, Math.min(maxScroll, top + delta - center))
          return
        }
        if (preview < 0) return
        const y = tick.top + tick.height / 2
        if (y < box.top || y > box.bottom) {
          clipped = true
          return
        }
        const slotBox = inPageBox(frame.getBoundingClientRect())
        const pane = inPageBox((frame.parentElement ?? frame).getBoundingClientRect())
        const width = readPrefs().turnNavPosition === TURN_NAV_POSITION_RIGHT_CENTER ? box.left - pane.left : pane.right - box.right
        position = { center: y - slotBox.top, width: Math.max(0, width - 8) }
      },
      write() {
        cancelLayout = undefined
        rail.toggleAttribute('data-more-above', (offset ?? top) > 0.5)
        rail.toggleAttribute('data-more-below', maxScroll - (offset ?? top) > 0.5)
        if (offset !== undefined) {
          rail.scrollTop = offset
          if (preview >= 0) layout()
        } else if (clipped) {
          // Keep the strip where the reader scrolled it until they leave.
          hidePreview()
        } else if (position && preview >= 0) {
          card.style.setProperty('--turn-center', `${position.center}px`)
          card.style.maxWidth = `${position.width}px`
          card.dataset.open = 'true'
          if (focusSave) {
            focusSave = false
            save.focus({ preventScroll: true })
          }
        }
      },
    })
  }

  function renderPreview() {
    const item = items[preview]
    const button = buttons[preview]
    if (!item || !button) return
    prompt.textContent = item.prompt || copy('turnNavUnavailable')
    // The host collapses line breaks in its bounded Markdown preview.
    const excerpt = item.response.replace(/(^|\s)#{1,6}\s+/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1')
    response.textContent = excerpt
    historyHint.textContent = item.loaded ? '' : copy('turnNavLoad')
    go.ariaLabel = button.ariaLabel
    const marked = saved.has(bookmarkKey(item))
    button.toggleAttribute('data-saved', marked)
    save.ariaPressed = String(marked)
    save.ariaLabel = copy(marked ? 'turnNavRemove' : 'turnNavSave')
  }

  function show(index: number, reveal = false) {
    cancelClose()
    if (!items[index]) return
    if (preview !== index) {
      if (preview < 0) closeOtherPopovers(POPOVER)
      markPreview(preview, false)
      preview = index
      markPreview(index, true)
      renderPreview()
    }
    layout(reveal)
  }

  function confirm(index: number) {
    const item = items[index]
    if (!item || conversationSessionId(findConversationSession()) !== sessionId) return
    // Paging the transcript moves different ticks under a stationary pointer.
    waitForMove = true
    cancelClose()
    hidePreview()
    jump.jumpTo(item.turn, single.isConnected ? conversationScroller() ?? undefined : undefined)
  }

  go.addEventListener('click', () => confirm(preview))
  save.addEventListener('click', () => {
    if (!items[preview]) return
    const key = bookmarkKey(items[preview])
    if (!saved.delete(key)) saved.add(key)
    renderPreview()
  })

  function indexOf(target: EventTarget | null) {
    return target instanceof HTMLButtonElement && target.parentNode === rail ? Number(target.dataset.index) : -1
  }

  rail.addEventListener('pointerdown', event => {
    if (event.pointerType === 'mouse') event.preventDefault()
  })
  rail.addEventListener('pointerover', event => {
    if (!waitForMove && event.pointerType !== 'touch') show(indexOf(event.target))
  })
  rail.addEventListener('pointermove', event => {
    if (event.pointerType === 'touch') return
    waitForMove = false
    const index = indexOf(event.target)
    if (index !== preview) show(index)
  })
  rail.addEventListener('scroll', () => layout(), { passive: true })
  rail.addEventListener('focusin', event => {
    if (event.target instanceof Element && event.target.matches(':focus-visible')) show(indexOf(event.target), true)
  })
  rail.addEventListener('click', event => {
    const index = indexOf(event.target)
    if (event.pointerType === 'touch' && preview !== index) show(index)
    else confirm(index)
  })

  function focusMark(index: number) {
    tabStop(index)
    buttons[index].focus({ preventScroll: true })
    show(index, true)
  }

  function onKey(event: KeyboardEvent) {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.shiftKey) return
    if (event.altKey) {
      jump.onKey(event)
      if (event.defaultPrevented) closeCard()
      return
    }
    // The next native tab stop can be an offscreen action in the oldest message.
    if (event.key === 'Tab' && owns(event.target)) {
      const session = findConversationSession()
      const input = session && findComposerInput(session)
      if (input && input.getClientRects().length) {
        input.focus({ preventScroll: true })
        if (document.activeElement === input) event.preventDefault()
      }
      return
    }
    if (event.target === save && event.key === 'ArrowLeft' && preview >= 0) {
      event.preventDefault()
      focusMark(preview)
      return
    }
    const index = indexOf(event.target)
    if (index < 0) return
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      focusSave = true
      show(index, true)
      return
    }
    let next: number
    switch (event.key) {
      case 'Home': next = 0; break
      case 'End': next = items.length - 1; break
      case 'ArrowUp': next = Math.max(0, index - 1); break
      case 'ArrowDown': next = Math.min(items.length - 1, index + 1); break
      default: return
    }
    event.preventDefault()
    focusMark(next)
  }

  function draw(next: TurnItem[], chat: NonNullable<ReturnType<typeof host.chatText>>) {
    // Reply chunks can replace the navigation snapshot without changing a single button.
    if (!copyChanged && next.length === items.length && next.every((item, i) => {
      const old = items[i]
      return item.id === old.id && item.turn === old.turn && item.prompt === old.prompt && item.loaded === old.loaded
    })) {
      const changed = preview >= 0 && items[preview].response !== next[preview].response
      items = next
      if (changed) renderPreview()
      return
    }
    const previous = items[preview]
    markPreview(preview, false)
    const focused = items[indexOf(document.activeElement)]
    const old = new Map(items.map((item, index) => [item.id, buttons[index]]))
    items = next
    rail.ariaLabel = chat('chat.turnNavigation.label')
    buttons = items.map((item, index) => {
      const button = old.get(item.id) ?? buildElement('button', 'dsh-claude-turn-rail-mark')
      button.type = 'button'
      button.dataset.index = String(index)
      button.tabIndex = -1
      button.ariaLabel = `${chat('chat.turnNavigation.jump', { turn: item.turn })}: ${item.prompt || copy('turnNavUnavailable')}`
      button.toggleAttribute('data-saved', saved.has(bookmarkKey(item)))
      button.toggleAttribute('data-unloaded', !item.loaded)
      button.removeAttribute('aria-current')
      if (rail.children[index] !== button) rail.insertBefore(button, rail.children[index] ?? null)
      return button
    })
    while (rail.children.length > items.length) rail.lastElementChild!.remove()
    current = -1
    if (previous) {
      preview = items.findIndex(item => item.id === previous.id)
      if (preview < 0) closeCard()
      else {
        markPreview(preview, true)
        renderPreview()
      }
    }
    if (focused) tabStop(items.findIndex(item => item.id === focused.id))
    copyChanged = false
  }

  function read() {
    const session = findConversationSession()
    const id = conversationSessionId(session)
    const scroller = conversationScroller()
    if (!session || !id || !scroller) return null
    const native = host.findRail()
    const next = host.turnItems(id)
    if (!next.length) return null
    const column = native ? null : conversationColumn()
    // ui-chat omits its native rail below two turns.
    const root = column?.parentElement?.parentElement
    const parent = native?.parentElement ?? (next.length === 1 && column?.querySelector(USER_ROW_SELECTOR) ? root?.parentElement : null)
    if (!parent) return null
    const state = native ? host.readCurrent(native, next, reading) : null
    const index = tailGap(scroller) <= 1 ? next.length - 1 : state?.index ?? 0
    return { id, native, parent, next, state, index }
  }

  function unmount() {
    jump.reset()
    unsubscribe?.()
    unsubscribe = undefined
    rail.remove()
    card.remove()
    single.remove()
    closeCard()
    cancelLayout?.()
    cancelLayout = undefined
    slot.release()
    replaced.release()
    items = []
    buttons = []
    rail.replaceChildren()
    sessionId = ''
    waitForMove = false
    reading = null
    current = -1
  }

  function sync(result: ReturnType<typeof read>) {
    const chat = host.chatText()
    if (!result || !chat) {
      if (sessionId) unmount()
      return
    }
    const { id, native, parent, next, state, index } = result
    if (!parent.isConnected || conversationSessionId(findConversationSession()) !== id || host.findRail() !== native
      || (state && !host.matchesCurrent(state))) {
      scheduleRefresh()
      return
    }
    if (id !== sessionId || native !== replaced.current()) {
      unmount()
      sessionId = id
      const offChat = findChatTarget(ctx, id)?.subscribe(scheduleRefresh)
      const offOutline = hostSessions(ctx)?.binding(id)?.session?.projections?.faceOf('turnOutline')?.subscribe(scheduleRefresh)
      unsubscribe = () => { offChat?.(); offOutline?.() }
    }
    replaced.mark(native)
    if (!native && single.parentElement !== parent) parent.prepend(single)
    const frame = native ? parent : single
    slot.mark(frame)
    if (rail.parentElement !== frame) frame.append(rail, card)
    reading = state
    const changed = next !== items || copyChanged
    if (changed) draw(next, chat)
    if (current !== index || changed) {
      buttons[current]?.removeAttribute('aria-current')
      current = index
      buttons[current]?.setAttribute('aria-current', 'location')
      if (!rail.contains(document.activeElement) || !rail.querySelector('[tabindex="0"]')) tabStop(Math.max(0, current))
      if (preview < 0 && !rail.contains(document.activeElement)) layout(true)
      else if (preview >= 0) layout()
    }
    jump.stampLanding()
  }

  function scheduleRefresh() {
    if (cancelFrame) return
    let result: ReturnType<typeof read> = null
    cancelFrame = requestFrame({
      read() { result = read() },
      write() { cancelFrame = undefined; sync(result) },
    })
  }

  let measured: ReturnType<typeof read> = null
  const offPrefs = subscribePrefs(() => { copyChanged = true; scheduleRefresh() })
  registerPopover(POPOVER, closeCard)
  ui.turnNav = {
    measure() { measured = read() },
    sync() { sync(measured); measured = null },
    owns,
    close(reason) {
      if (reason === 'escape' && preview >= 0 && owns(document.activeElement)) focusMark(preview)
      closeCard()
    },
    onKey,
    onCopyChange() { copyChanged = true; scheduleRefresh() },
    reposition(reason, scrolled) {
      if (reason === 'scroll') {
        const scroller = conversationScroller()
        if (!scrolled.some(target => target === scroller || (target instanceof Node && replaced.current()?.contains(target)))) return
      } else layout(preview < 0)
      scheduleRefresh()
    },
  }
  return () => {
    offPrefs()
    cancelFrame?.()
    unmount()
    host.stop()
    unregisterPopover(POPOVER)
    delete ui.turnNav
  }
}
