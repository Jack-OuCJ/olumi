// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { createTurnNavHost } from '../packages/client/src/shared/turn-nav-host.ts'
import type { HostChatNode, HostLoadedTurn, HostOutlineTurn } from '../packages/contracts/src/services.ts'

interface Chat {
  loadThrough?: (seq: number) => Promise<void>
  getSnapshot?: () => { loadingOlder: boolean }
  subscribe?: (fn: () => void) => () => void
  outline?: HostOutlineTurn[]
  loaded: HostLoadedTurn[]
  nodes?: Map<string, HostChatNode>
  timeline?: { turns: Map<number, { start: { seq: number } }> }
}

function navigatorFor(chats: Record<string, Chat>) {
  const sessions = {
    binding: (id: string) => ({ session: { ...chats[id], projections: {
      faceOf: (name: string) => ({ getSnapshot: () => name === 'turnOutline' ? chats[id].outline : undefined }),
    } } }),
  }
  const uiConversation = {
    binding: (id: string) => ({ target: (name: string) => name === 'chat' ? {
      getSnapshot: () => ({ navigation: { items: () => chats[id].loaded }, nodes: chats[id].nodes, timeline: chats[id].timeline }),
    } : null }),
  }
  return createTurnNavHost({
    get: name => name === 'sessions' ? sessions : name === 'uiConversation' ? uiConversation : undefined,
    effect() {},
  })
}

it('keeps repeated prompts paired with their own history, partial or streaming answer in rail order', () => {
  const chat = {
    outline: [
      { turn: 2, seq: 10, prompt: '继续', response: '环湖' },
      { turn: 3, seq: 17, prompt: '继续', response: '石桥' },
      { turn: 4, seq: 24, prompt: '继续', response: '林道' },
      { turn: 5, seq: -1, prompt: '损坏', response: '忽略' },
    ],
    loaded: [
      { turn: 3, anchorKey: 'step', prompt: '', response: '' },
      { turn: 4, anchorKey: 'four', prompt: '继续', response: '山顶' },
      { turn: 6, anchorKey: 'six', prompt: '继续', response: '' },
    ],
  }
  const host = navigatorFor({ lake: chat })
  const first = host.turnItems('lake')
  expect(first).toMatchObject([
    { turn: 2, prompt: '继续', response: '环湖', loaded: false },
    { turn: 3, prompt: '继续', response: '石桥', loaded: true },
    { turn: 4, prompt: '继续', response: '山顶', loaded: true },
    { turn: 6, prompt: '继续', response: '', loaded: true },
  ])
  expect(host.turnItems('lake')).toBe(first)
  chat.loaded = [...chat.loaded.slice(0, 2), { ...chat.loaded[2], response: '下山' }]
  expect(host.turnItems('lake')[3].response).toBe('下山')
  expect(first[3].response).toBe('')
})

it('keeps bookmarks on the opening user across paging, a session switch and a missing outline', () => {
  const earlier = { turn: 5, seq: 111, prompt: '继续', response: '湖边' }
  const latest = { turn: 6, seq: 129, prompt: '继续', response: '山顶' }
  const chat: Chat = {
    outline: [earlier, latest],
    loaded: [{ ...latest, anchorKey: 'new' }],
    nodes: new Map([
      ['new', { key: 'new', kind: 'user', data: { messageId: 'new-id' } }],
      ['steer', { key: 'steer', kind: 'steering', data: { messageId: 'intervention' } }],
    ]),
  }
  const other = {
    outline: [earlier], loaded: [{ ...earlier, anchorKey: 'another' }],
    nodes: new Map([['another', { key: 'another', kind: 'user', data: { messageId: 'other-id' } }]]),
  }
  const host = navigatorFor({ lake: chat, other })
  const initial = host.turnItems('lake').map(item => item.id)
  expect(initial).toEqual(['seq:111', 'message:new-id'])
  expect(host.turnItems('other')[0].id).toBe('message:other-id')
  chat.nodes?.set('old', { key: 'old', kind: 'user', data: { messageId: 'old-id' } })
  chat.loaded = [{ ...earlier, anchorKey: 'old' }]
  expect(host.turnItems('lake').map(item => item.id)).toEqual(initial)
  chat.outline = undefined
  expect(host.turnItems('lake')[0].id).toBe(initial[0])
})

it('keeps the user identity when its turn starts before the outline arrives', () => {
  const chat: Chat = {
    loaded: [{ turn: 5, anchorKey: 'opening', prompt: '继续', response: '' }],
    nodes: new Map([['opening', { key: 'opening', kind: 'user', data: { messageId: 'u5', seq: 115 } }]]),
    timeline: { turns: new Map([[5, { start: { seq: 111 } }]]) },
  }
  const host = navigatorFor({ lake: chat })
  expect(host.turnItems('lake')[0].id).toBe('message:u5')
  chat.loaded = []
  chat.timeline = undefined
  chat.outline = [{ turn: 5, seq: 111 }]
  expect(host.turnItems('lake')).toEqual([{ turn: 5, id: 'message:u5', prompt: '', response: '', loaded: false }])
})

it('titles attachment-only questions from the opening user, never steering, reasoning or tool output', () => {
  const chat: Chat = {
    outline: [{ turn: 1, seq: 1, prompt: 'later intervention' }],
    loaded: ['doc', 'image', 'step', 'steer'].map((anchorKey, i) => ({ turn: i + 1, anchorKey, prompt: '', response: '' })),
    nodes: new Map([
      ['doc', { key: 'doc', kind: 'user', data: { messageId: 'u1', content: [
        { type: 'text', text: ' ' }, { type: 'file', attachment: { name: 'trail map.pdf' } },
      ] } }],
      ['image', { key: 'image', kind: 'user', data: { messageId: 'u2', content: [
        { type: 'image', attachment: { mediaType: 'image/png' } },
      ] } }],
      ['step', { key: 'step', kind: 'assistant-step', data: { blocks: [
        { kind: 'reasoning', text: 'private' }, { kind: 'tool', text: 'log' },
      ] } }],
      ['steer', { key: 'steer', kind: 'steering', data: { messageId: 's', content: [
        { type: 'file', attachment: { name: 'not an opener' } },
      ] } }],
    ]),
  }
  expect(navigatorFor({ lake: chat }).turnItems('lake')).toMatchObject([
    { prompt: 'trail map.pdf', response: '' }, { prompt: 'image/png', response: '' },
    { prompt: '', response: '' }, { prompt: '', response: '' },
  ])
})

it.each(['success', 'failure', 'switch', 'busy', 'cancel'])('loads a partial turn before pressing its mark: %s', async outcome => {
  vi.useFakeTimers()
  const request = Promise.withResolvers<void>()
  const listeners = new Set<() => void>()
  let busy = outcome === 'busy' || outcome === 'cancel'
  const chat: Chat = {
    loadThrough: vi.fn(() => request.promise),
    getSnapshot: () => ({ loadingOlder: busy }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    outline: [{ turn: 3, seq: 17, prompt: '继续', response: '石桥' }, { turn: 4, seq: 25 }],
    loaded: [{ turn: 3, anchorKey: 'step', prompt: '', response: '石桥' }],
    nodes: new Map([['step', { key: 'step', kind: 'assistant-step' }]]),
  }
  const host = navigatorFor({ lake: chat })
  const view = document.createElement('div')
  view.dataset.phase = 'active'
  view.innerHTML = `<div data-conversation-session="lake"><div data-conversation-scroll>
    <nav data-dsh-claude-part="rail-frame"><button>3</button><button>4</button></nav>
  </div></div>`
  document.body.append(view)
  try {
    const pressed = vi.fn()
    expect(host.turnItems('lake')[0]).toMatchObject({ prompt: '继续', response: '石桥', loaded: false })
    expect(chat.loadThrough).not.toHaveBeenCalled()
    host.jumpToTurn(3, pressed)
    if (busy) {
      await vi.advanceTimersByTimeAsync(100)
      expect(chat.loadThrough).not.toHaveBeenCalled()
      if (outcome === 'cancel') host.cancelJump()
      busy = false
      listeners.forEach(fn => fn())
      await vi.advanceTimersByTimeAsync(40)
      expect(listeners.size).toBe(0)
      if (outcome === 'cancel') {
        expect(chat.loadThrough).not.toHaveBeenCalled()
        expect(pressed).not.toHaveBeenCalled()
        return
      }
    }
    expect(chat.loadThrough).toHaveBeenCalledWith(17)
    expect(pressed).not.toHaveBeenCalled()
    if (outcome === 'switch') view.firstElementChild!.setAttribute('data-conversation-session', 'other')
    if (outcome !== 'failure') {
      chat.nodes!.set('opener', { key: 'opener', kind: 'user', data: { messageId: 'user-id' } })
      chat.loaded = [{ ...chat.loaded[0], anchorKey: 'opener', prompt: '继续' }]
    }
    // The session loader resolves even when a failed page leaves the window unchanged.
    request.resolve()
    await vi.advanceTimersByTimeAsync(600)
    expect(pressed).toHaveBeenCalledTimes(outcome === 'success' || outcome === 'busy' ? 1 : 0)
    expect(chat.loadThrough).toHaveBeenCalledOnce()
  } finally {
    host.stop()
    view.remove()
    vi.useRealTimers()
  }
})

it('drops a pending mark press on session change but still lets search jump by turn', () => {
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
  const chat = { outline: [{ turn: 1, seq: 1 }, { turn: 7, seq: 50 }], loaded: [] }
  const host = navigatorFor({ lake: chat, other: chat })
  const view = document.createElement('div')
  view.dataset.phase = 'active'
  view.innerHTML = `<div data-conversation-session="lake"><div data-conversation-scroll>
    <nav data-dsh-claude-part="rail-frame"><button>1</button></nav>
  </div></div>`
  document.body.append(view)
  try {
    const pressed = vi.fn()
    host.jumpToTurn(7, pressed)
    expect(pressed).not.toHaveBeenCalled()
    view.querySelector('[data-conversation-session]')!.setAttribute('data-conversation-session', 'other')
    const mark = document.createElement('button')
    const clicked = vi.fn()
    mark.addEventListener('click', clicked)
    view.querySelector('nav')!.append(mark)
    vi.advanceTimersToNextFrame()
    expect(clicked).not.toHaveBeenCalled()
    expect(pressed).not.toHaveBeenCalled()
    host.jumpToTurn(7, pressed)
    expect(clicked).toHaveBeenCalledOnce()
    expect(pressed).toHaveBeenCalledWith(view.querySelector('[data-conversation-scroll]'), 0)
  } finally {
    host.stop()
    view.remove()
    vi.useRealTimers()
  }
})
