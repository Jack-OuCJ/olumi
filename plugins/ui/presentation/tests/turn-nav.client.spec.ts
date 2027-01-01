// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { install } from '../packages/client/src/features/turn-nav/turn-nav.ts'

const motion = vi.hoisted(() => ({ reduced: true }))
vi.mock('../packages/client/src/core/prefs.ts', () => ({
  readPrefs: () => ({ turnNavPosition: 'left-center' }), subscribePrefs: () => () => {}, motionReduced: () => motion.reduced,
}))
vi.mock('../packages/client/src/shared/motion.ts', () => ({
  motionMs: (token: string) => token.endsWith('flight') ? 400 : 1400,
  motionEaseAt: (_token: string, progress: number) => progress,
}))
vi.mock('../packages/engine/src/scroll-owner.ts', () => ({
  holdReader: vi.fn(),
  writeScroll: (scroller: HTMLElement, value: number) => { scroller.scrollTop = value; return true },
}))

afterEach(() => {
  motion.reduced = true
  document.body.replaceChildren()
  vi.useRealTimers()
})

function mount() {
  vi.useFakeTimers()
  document.body.innerHTML = `<div data-phase="active"><section data-conversation-session="a">
    <div data-conversation-scroll><div><nav data-dsh-claude-part="rail-frame">
      <button></button><button aria-current="true"></button>
    </nav></div><div data-chat-flow><div data-chat-turn="1" data-chat-flow-kind="user"></div></div></div>
  </section></div>`
  const native = document.querySelector('nav')!
  const opened = vi.fn()
  native.addEventListener('click', opened)
  const turns = [
    { turn: 1, anchorKey: 'first', prompt: '继续', response: '湖边' },
    { turn: 2, anchorKey: 'last', prompt: '继续', response: '' },
  ]
  const outline = turns.map((item, i) => ({ ...item, seq: i * 10 + 1 }))
  const listeners = new Set<() => void>()
  function subscribe(fn: () => void) { listeners.add(fn); return () => listeners.delete(fn) }
  const chat = { subscribe, getSnapshot: () => ({ navigation: { items: () => turns } }) }
  const services: Record<string, object> = {
    sessions: { binding: () => ({ session: { projections: { faceOf: () => ({ subscribe, getSnapshot: () => outline }) } } }) },
    uiConversation: { binding: () => ({ target: () => chat }) },
    locale: { bind: () => (key: string, params?: { turn: number }) => `${key} ${params?.turn ?? ''}` },
  }
  const ui: Parameters<typeof install>[1] = { retire: vi.fn() }
  const stop = install({ get: key => services[key], effect() {} }, ui)
  const nav = ui.turnNav!
  function sync(id: string) {
    document.querySelector('section')!.dataset.conversationSession = id
    nav.measure!()
    nav.sync!()
    vi.advanceTimersByTime(40)
  }
  sync('a')
  const marks = () => [...document.querySelectorAll<HTMLButtonElement>('nav button[aria-label]')]
  const bookmark = () => document.querySelector<HTMLButtonElement>('button[aria-pressed]')!
  const preview = () => document.querySelector('[data-open="true"]')?.textContent
  const key = (key: string) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
    document.activeElement!.dispatchEvent(event)
    nav.onKey!(event)
    vi.advanceTimersByTime(40)
  }
  return { marks, bookmark, preview, nav, sync, key, opened, listeners, stop, chat, turns }
}

it('previews by keyboard without jumping, scopes bookmarks and releases the native rail on teardown', () => {
  const { marks, bookmark, preview, nav, sync, key, opened, listeners, stop } = mount()
  try {
    expect(marks().map(m => m.tabIndex)).toEqual([-1, 0])
    expect(marks()[1].ariaCurrent).toBe('location')
    marks()[1].focus()
    key('Home')
    expect(document.activeElement).toBe(marks()[0])
    expect(preview()).toBe('继续湖边')
    key('ArrowRight')
    expect(document.activeElement).toBe(bookmark())
    bookmark().click()
    expect(bookmark().ariaPressed).toBe('true')
    nav.close!('escape')
    expect(document.activeElement).toBe(marks()[0])
    expect(preview()).toBeUndefined()
    for (const [id, pressed] of [['b', 'false'], ['a', 'true']]) {
      sync(id)
      marks()[1].focus()
      key('ArrowUp')
      expect(bookmark().ariaPressed).toBe(pressed)
    }
    bookmark().click()
    expect(bookmark().ariaPressed).toBe('false')
    expect(opened).not.toHaveBeenCalled()
    marks()[0].click()
    expect(opened).toHaveBeenCalledTimes(1)
    expect(preview()).toBeUndefined()
  } finally { stop() }
  expect(listeners.size).toBe(0)
  expect(document.querySelectorAll('nav')).toHaveLength(1)
})

it('highlights a distant loaded opener only on arrival and yields to a reader scroll', () => {
  motion.reduced = false
  const { marks, stop } = mount()
  const scroller = document.querySelector<HTMLElement>('[data-conversation-scroll]')!
  const landed = () => document.querySelector('[data-dsh-claude-turn-nav-landed]')
  document.querySelector('nav')!.addEventListener('click', () => { scroller.scrollTop = 120 })
  try {
    scroller.scrollTop = 62000
    marks()[0].click()
    vi.advanceTimersByTime(200)
    expect(scroller.scrollTop).toBeGreaterThan(120)
    expect(scroller.scrollTop).toBeLessThan(62000)
    expect(landed()).toBeNull()
    vi.advanceTimersByTime(300)
    expect(scroller.scrollTop).toBe(120)
    expect(landed()?.getAttribute('data-chat-turn')).toBe('1')
    scroller.scrollTop = 62000
    marks()[0].click()
    vi.advanceTimersByTime(100)
    scroller.scrollTop = 50000
    vi.advanceTimersByTime(500)
    expect(scroller.scrollTop).toBe(50000)
    expect(landed()).toBeNull()
  } finally { stop() }
})

it('refreshes only the previewed reply and closes on session change', () => {
  const { marks, preview, sync, listeners, stop, chat, turns } = mount()
  try {
    const hover = (i: number) => marks()[i].dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }))
    hover(1)
    vi.advanceTimersByTime(40)
    expect(preview()).toBe('继续')
    const update = (response: string) => {
      const updated = [turns[0], { ...turns[1], response }]
      chat.getSnapshot = () => ({ navigation: { items: () => updated } })
      listeners.forEach(fn => fn())
      vi.advanceTimersByTime(40)
    }
    update('桥')
    expect(preview()).toBe('继续桥')
    hover(0)
    update('桥头')
    expect(preview()).toBe('继续湖边')
    sync('b')
    expect(preview()).toBeUndefined()
  } finally { stop() }
})

it('does not reopen under a stationary pointer when history repositions the rail after a jump', () => {
  const { marks, preview, stop } = mount()
  try {
    const pointer = (i: number, type: string) => marks()[i].dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType: 'mouse' }))
    pointer(0, 'pointerover')
    vi.advanceTimersByTime(40)
    expect(preview()).toBe('继续湖边')
    marks()[0].click()
    pointer(1, 'pointerover')
    vi.advanceTimersByTime(40)
    expect(preview()).toBeUndefined()
    pointer(1, 'pointermove')
    vi.advanceTimersByTime(40)
    expect(preview()).toBe('继续')
  } finally { stop() }
})
