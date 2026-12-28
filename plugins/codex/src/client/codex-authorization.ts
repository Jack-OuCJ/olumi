/** Client actions for the native Codex credential. The Host owns grants and permissions. */
import type { Context } from '@deepseek-ai/cordis'
import type { AuthorizationAnswer, AuthorizationFrame } from '@deepseek-ai/dsh-api-remotes/client'
import type { OwnerOf } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'

/** Adapter-owned credential key and native authorization slot key. */
export const CODEX_CREDENTIAL = 'llm-pi-ai/openai-codex'

/** One login attempt belongs to the editor that started it. */
export interface CodexSignIn extends AsyncIterable<AuthorizationFrame> {
  /** @param answer - the answer to this stream's current prompt. */
  send(answer: AuthorizationAnswer): void
}

/** Redacted status and actions for one editor. */
export interface CodexAuthorizationControls extends Pick<OwnerOf<'settings.models.authorization'>, 'status' | 'refresh'> {
  /** @param signal - cancel when the editor closes. @returns the initiating editor's stream. */
  start(signal: AbortSignal): CodexSignIn
  /** @returns whether the Host confirmed removal of the stored grant. */
  signOut(): Promise<boolean>
}

/**
 * Bind actions to the current registration, without replaying sign-in after a disconnect.
 * @param remote - Host authorization methods.
 * @param lifetime - abort on slot removal, even before the editor unmounts.
 * @returns the actions for a single Codex registration.
 */
export function bindCodexAuthorization(
  remote: Context['remote']['authorization'], lifetime: AbortSignal,
): Pick<CodexAuthorizationControls, 'start' | 'signOut'> & { isLive: () => boolean } {
  return {
    isLive: () => !lifetime.aborted,
    start: (signal) => {
      lifetime.throwIfAborted()
      return remote.signIn(CODEX_CREDENTIAL, AbortSignal.any([lifetime, signal]))
    },
    signOut: async () => !lifetime.aborted && (await remote.signOut(CODEX_CREDENTIAL)).ok,
  }
}
