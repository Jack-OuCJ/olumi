// @vitest-environment jsdom
import { syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { apply as applyMenus, inject as injectMenus } from '@deepseek-ai/dsh-client-ui-context-menu/client'
/** Conversation assembly acceptance independent of Tool presentation. */
import * as views from '../src/client/index.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent } from '@testing-library/react'
import { useState } from 'react'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { ISession } from '@deepseek-ai/dsh-api-session-controller/client'
import type { PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import {
  SlotTestRuntime, usePinnedBrowserLanguages, stubConfigForm,
} from '@deepseek-ai/dsh-client-test-runtime'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SessionSeq, type SessionId } from '@deepseek-ai/dsh-session/types'
import type { WorkspaceId } from '@deepseek-ai/dsh-workspace/types'

// jsdom implements no Range geometry (Lexical's scroll-into-view measures the
// caret with one once the surface is genuinely contenteditable).
Range.prototype.getBoundingClientRect = () => ({
  top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}),
})


usePinnedBrowserLanguages('zh-CN')


const SID = 's1' as SessionId

/** jsdom has no ResizeObserver; the composer seat publishes its height through one. */
class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})
beforeEach(() => {
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
})

type AppRootProps = PropsRenderSlots<'main'>
function AppRoot({ renderSlot }: AppRootProps) {
  return <>{renderSlot('main', {}, { entryKey: 'conversation' })}</>
}

const LAYOUT_CHILDREN = {
  'main': { kind: 'keyed', scope: 'root' },
} as const

function provideWorkspaceNavigation(runtime: SlotTestRuntime): (id: SessionId) => void {
  let mainReference: ReturnType<typeof runtime.sessions.retain> | undefined
  const openSession = (id: SessionId): void => {
    const next = runtime.sessions.retain(id, { source: 'mainView', facets: { conversation: true } })
    mainReference?.release()
    mainReference = next
  }
  runtime.ctx.provide('uiWorkspace', {
    openWorkspace: vi.fn(async (_workspaceId: WorkspaceId, beforeOpen: (id: SessionId) => void) => {
      beforeOpen(SID)
      openSession(SID)
    }),
    openSession,
  } as never)
  return openSession
}

async function bench() {
  const runtime = await SlotTestRuntime.create()
  const openSession = provideWorkspaceNavigation(runtime)
  runtime.ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  await runtime.mount({ inject: [...injectMenus], apply: applyMenus }, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await runtime.sessions.add({
    id: SID,
    summary: { title: 'S', displayTitle: 'S', cwd: '/proj' },
    session: {
      loadOlder: vi.fn<ISession['loadOlder']>(),
      prompt: vi.fn<ISession['prompt']>(async () => ({ ok: true, value: { accepted: true } })),
    },
  })
  openSession(SID)
  await runtime.root.declare(LAYOUT_CHILDREN, AppRoot)
  await runtime.mount({ inject: [...inject], apply }, syncedConfig({ busyEnter: 'queue', detachedViewLimit: 10, maxConcurrentFileUploads: 2 }))
  const feature = await runtime.mount(views)
  return { runtime, feature }
}

function SessionRow({ sessionId, useSession }: PropsRuntime<'conversation.view'>) {
  const [expanded, setExpanded] = useState(false)
  const running = useSession(session => session.running)
  return (
    <button aria-expanded={expanded} onClick={() => { setExpanded(!expanded) }}>
      {sessionId}:{running ? 'running' : 'done'}
    </button>
  )
}

describe('main Conversation views', () => {
  it('restores the same row and draft surface with the latest Session state, isolated from the foreground', async () => {
    const { runtime } = await bench()
    try {
      const other = await runtime.sessions.add({ id: 'other' })
      runtime.slots.register({ name: 'conversation.view', id: 'chat' }, SessionRow)
      await runtime.flush()
      const recent = runtime.sessions.retainFor(runtime.ctx, SID, { source: 'recentViews' })
      const view = runtime.renderRoot()
      const row = view.getByText('s1:done')
      const draft = view.getByRole('textbox')
      fireEvent.click(row)
      draft.focus()
      expect(document.activeElement).toBe(draft)
      act(() => { runtime.ctx.uiWorkspace.openSession(other) })
      const otherRow = view.getByText('other:done')
      expect(otherRow.getAttribute('aria-expanded')).toBe('false')
      expect(row.isConnected).toBe(false)
      expect(draft.isConnected).toBe(false)
      expect(document.querySelectorAll('[data-conversation-scroll]')).toHaveLength(1)
      expect(document.activeElement).toBe(view.getByRole('textbox'))
      await runtime.sessions.appendEvent(SID, {
        type: 'event', event: { type: 'turn/start', seq: SessionSeq(1), time: 1, data: { turn: 1 } },
      })
      expect(runtime.ctx.uiConversation.binding(SID).openTurn.getSnapshot()).toBe(1)
      expect(runtime.ctx.uiConversation.binding(other).openTurn.getSnapshot()).toBeUndefined()
      await runtime.sessions.updateSessionSnapshot(SID, (session) => { session.running = true })
      expect(view.queryByText('s1:running')).toBeNull()
      expect(view.getByText('other:done')).toBe(otherRow)
      act(() => {
        runtime.sessions.retainFor(runtime.ctx, other, { source: 'recentViews' })
        runtime.ctx.uiWorkspace.openSession(SID)
        recent.release()
      })
      expect(view.getByText('s1:running')).toBe(row)
      expect(row.getAttribute('aria-expanded')).toBe('true')
      expect(view.getByRole('textbox')).toBe(draft)
      expect(document.activeElement).toBe(draft)
      expect(otherRow.isConnected).toBe(false)
      act(() => { runtime.ctx.uiWorkspace.openSession(other) })
      expect(view.getByText('other:done')).toBe(otherRow)
      expect(row.isConnected).toBe(false)
    } finally {
      await runtime.dispose()
    }
  })

  it('leaves a removed foreground Session to its main owner without replacing the disabled composer', async () => {
    const { runtime } = await bench()
    try {
      const view = runtime.renderRoot()
      const draft = view.getByRole('textbox')
      await runtime.sessions.remove(SID)
      expect(runtime.sessions.retainInfo(SID).getSnapshot().retainedBy).toEqual({ mainView: 1 })
      expect(view.getByRole('textbox')).toBe(draft)
      expect(draft.getAttribute('aria-disabled')).toBe('true')
    } finally {
      await runtime.dispose()
    }
  })

  it('releases older views on capacity, loss of recent retention, removal and unmount without owning connections', async () => {
    const { runtime } = await bench()
    try {
      const second = await runtime.sessions.add({ id: 'second' })
      const third = await runtime.sessions.add({ id: 'third' })
      const more: SessionId[] = []
      for (let i = 4; i <= 12; i++) more.push(await runtime.sessions.add({ id: `session-${i}` }))
      const info = (id: SessionId) => runtime.sessions.retainInfo(id).getSnapshot()
      const select = (id: SessionId) => { act(() => { runtime.ctx.uiWorkspace.openSession(id) }) }
      runtime.sessions.retainFor(runtime.ctx, SID, { source: 'recentViews' })
      const recentSecond = runtime.sessions.retainFor(runtime.ctx, second, { source: 'recentViews' })
      for (const id of [third, ...more]) runtime.sessions.retainFor(runtime.ctx, id, { source: 'recentViews' })
      const view = runtime.renderRoot()
      const firstDraft = view.getByRole('textbox')
      select(second)
      expect(info(SID)).toMatchObject({
        retainedBy: { recentViews: 1, conversationView: 1 }, retainedFacets: { conversationCache: 1 }, connectionCount: 1,
      })
      select(third)
      for (const id of more.slice(0, -1)) select(id)
      for (const id of [SID, second, third, ...more.slice(0, -2)]) {
        expect(info(id).retainedFacets?.conversationCache).toBe(1)
      }
      select(SID)
      expect(view.getByRole('textbox')).toBe(firstDraft)
      expect(info(second).retainedBy.conversationView).toBe(1)
      select(more.at(-1)!)
      expect(info(second).retainedBy).toEqual({ recentViews: 1 })
      expect(info(second).retainedFacets).toBeUndefined()
      expect(info(third).connectionCount).toBe(1)
      act(() => { recentSecond.release() })
      expect(info(second).referenceCount).toBe(0)
      select(SID)
      expect(view.getByRole('textbox')).toBe(firstDraft)
      select(third)
      await runtime.sessions.remove(SID)
      expect(info(SID).retainedBy).toEqual({ recentViews: 1 })
      view.unmount()
      expect(info(third).retainedBy).toEqual({ mainView: 1, recentViews: 1 })
    } finally {
      await runtime.dispose()
    }
  })
})

it('releases views and panel preferences on unload and keeps the foreground panel usable', async () => {
  const { runtime, feature } = await bench()
  try {
    const view = runtime.renderRoot()
    const info = () => runtime.sessions.retainInfo(SID).getSnapshot().retainedBy
    const policy = runtime.ctx.get('panelTransitions')
    expect(policy?.resolve({ darwin: true, drawer: false, rightChanged: false })).toEqual({ instant: true, retainHidden: true })
    expect(policy?.resolve({ darwin: false, drawer: false, rightChanged: true }).instant).toBe(true)
    expect(info().conversationView).toBe(1)
    await act(async () => { await feature.dispose() })
    expect(info().conversationView).toBeUndefined()
    expect(runtime.ctx.get('panelTransitions')).toBeUndefined()
    expect(view.getByRole('textbox')).toBeTruthy()
    await act(async () => { await runtime.mount(views) })
    expect(info().conversationView).toBe(1)
    expect(view.getAllByRole('textbox')).toHaveLength(1)
  } finally {
    await runtime.dispose()
  }
})
