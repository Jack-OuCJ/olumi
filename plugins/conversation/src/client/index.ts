/** Reversible presentation of the main Session and its surrounding columns. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { PanelTransitions } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import { BoundPanel, RetainedViews, type ConversationPanelInjected } from './RetainedViews.tsx'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** Mounted Conversation occurrence, including an inactive view. */
    conversationView: unknown
  }
}

/** Client services used to retain views without opening extra connections. */
export const inject = ['slots', 'sessions', 'uiSession']

/**
 * Keep the official panel factory and Session ownership intact.
 * @param ctx - Client plugin scope.
 */
export function apply(ctx: Context): void {
  const { sessions, uiSession, slots } = ctx
  ctx.effect(() => ctx.reflect.provide('panelTransitions', {
    resolve: ({ darwin, drawer, rightChanged }) => ({
      instant: rightChanged || (darwin && !drawer),
      retainHidden: darwin,
    }),
  } satisfies PanelTransitions), 'Conversation column transitions')
  slots.inject('conversation.presentation', function* () {
    yield slots.register({
      name: 'conversation.presentation', priority: -1,
      children: { 'conversation.retained.panel': { kind: 'single', scope: 'session-maybe' } },
      inject: (): ConversationPanelInjected => ({
        hooks: { mainSession: uiSession.adapter.current },
        retainView: id => sessions.retain(id, {
          source: 'conversationView', connection: false, facets: { conversationCache: true },
        }),
      }),
    }, RetainedViews)
    yield slots.register({ name: 'conversation.retained.panel' }, BoundPanel)
  })
}
