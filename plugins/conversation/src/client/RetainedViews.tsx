/** Main Conversation views share history with Workspace navigation but own their mounted subtrees. */
import { Activity, useCallback, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SessionReference } from '@deepseek-ai/dsh-api-session-controller/client'
import type { HostObservable, InjectFace, PropsRenderFactories, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import css from './RetainedViews.module.css'

/** The default Provider selection and one independent Provider target per mounted Session. */
export interface ConversationPanelInjected {
  readonly hooks: {
    readonly mainSession: HostObservable<{ readonly key: string | undefined }>
  }
  readonly retainView: (id: SessionId) => SessionReference
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** One panel bound to the retained or foreground Session. */
    'conversation.retained.panel': { kind: 'single'; scope: 'session-maybe' }
  }
}

/**
 * @param props - The renderer's registered factories under this view's Session provider.
 * @returns A new occurrence of the standard panel.
 */
export function BoundPanel({ renderFactorySlot }: PropsRenderFactories) {
  return renderFactorySlot('conversation.panel', {})
}

type PanelProps = PropsRuntime<'conversation.presentation'> & PropsRenderSlots<'conversation.retained.panel'> & InjectFace<ConversationPanelInjected>

interface View {
  readonly id: SessionId | undefined
  /** Mount identity survives the empty Hero adopting its first Session. */
  readonly key: number
}

function MountedConversation({ retainId, active, SessionProvider, renderSlot, retainView }:
  Pick<PanelProps, 'SessionProvider' | 'renderSlot' | 'retainView'> & { retainId: SessionId | undefined; active: boolean }) {
  const [reference, setReference] = useState<SessionReference>()
  const retain = useCallback((anchor: HTMLTemplateElement | null) => {
    if (anchor === null || retainId === undefined) return
    const owned = retainView(retainId)
    setReference(owned)
    return () => { owned.release() }
  }, [retainId, retainView])

  // Activity pauses subscriptions and focus handlers. Detaching also excludes the inactive
  // conversation from document-wide queries. Bracket descendant layout work with the two refs:
  // restore the host before measuring on reveal, and leave it connected through scroll cleanup.
  const [host] = useState(() => {
    const element = document.createElement('div')
    element.className = css.viewHost as string
    return element
  })
  const connect = useCallback((anchor: HTMLTemplateElement | null) => { anchor?.after(host) }, [host])
  const disconnect = useCallback(() => () => { host.remove() }, [host])
  const body = useMemo(() => renderSlot('conversation.retained.panel', {}), [renderSlot])
  const empty = useCallback(() => body, [body])
  return (
    <>
      <Activity mode={active ? 'visible' : 'hidden'}>
        <template ref={connect} />
        {createPortal(
          <SessionProvider {...(active ? {} : { session: reference })} empty={empty}>{body}</SessionProvider>,
          host,
        )}
        <template ref={disconnect} />
      </Activity>
      <template ref={retain} />
    </>
  )
}

/**
 * Preserve recently viewed Conversations only while Workspace keeps their history.
 * @param props - main selection, retention, and the declared Conversation renderer.
 * @returns the foreground Conversation followed by detached views in most-recent-first order.
 */
export function RetainedViews({
  useMainSession, useSessions, detachedViewLimit, SessionProvider, renderSlot, retainView,
}: PanelProps) {
  const id = useMainSession(binding => binding.key as SessionId | undefined)
  // The inherited main binding can still render a removed Session's disabled composer.
  const listed = useSessions(({ byId }) => id === undefined ? undefined : byId[id]?.id)
  const [views, setViews] = useState<readonly [View, ...View[]]>([{ id, key: 0 }])
  const [current] = views
  const kept = useSessions(({ byId }) => views.filter((view) => {
    if (view.id === undefined || view.id === id) return false
    const owners = byId[view.id]?.retainedBy
    // Source keys exist only for positive counts. During navigation the incoming main reference
    // can replace Workspace's recentViews reference before the outgoing main releases.
    return owners !== undefined && (Object.hasOwn(owners, 'recentViews') || Object.hasOwn(owners, 'mainView'))
  }).slice(0, detachedViewLimit), (a, b) => a.length === b.length && a.every((view, index) => view === b[index]))
  if (current.id !== id || views.length !== kept.length + 1) {
    const selected = views.find(view => view.id === id)
    const newKey = Math.max(...views.map(view => view.key)) + 1
    const next = selected ?? { id, key: current.id === undefined ? current.key : newKey }
    setViews([next, ...kept])
  }
  return <>{views.map(view => (
    <MountedConversation
      key={view.key}
      active={view.id === id}
      retainId={view.id === id ? listed : view.id}
      SessionProvider={SessionProvider}
      renderSlot={renderSlot}
      retainView={retainView}
    />
  ))}</>
}
