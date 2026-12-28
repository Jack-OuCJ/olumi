/** Native Codex sign-in for the Models provider editor. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { bindCodexAuthorization, CODEX_CREDENTIAL } from './codex-authorization.ts'
import { CodexAuthorization } from './CodexSignInField.tsx'
import { codexCopy, type CodexKey } from './locales.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'olumi.codex': CodexKey
  }
}

/** Hosts without authorization support keep the ordinary provider editor. */
export const inject = ['slots', 'locale']

/** @param ctx - Client context owning the dictionaries and per-editor registration. */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('olumi.codex', codexCopy), 'olumi-codex: dictionaries')
  ctx.inject(['remote', 'remote:authorization'], (child) => {
    child.slots.inject('settings.models.authorization', function* () {
      const lifetime = new AbortController()
      const actions = bindCodexAuthorization(child.remote.authorization, lifetime.signal)
      yield () => { lifetime.abort() }
      yield child.slots.register({
        name: 'settings.models.authorization', key: CODEX_CREDENTIAL, locale: 'olumi.codex',
        inject: () => actions,
      }, CodexAuthorization)
    })
  })
}
