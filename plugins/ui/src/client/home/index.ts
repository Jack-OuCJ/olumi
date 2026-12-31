/** Contribute only to the standalone home, without wrapping the resident editor. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { PreferenceStore } from '../settings/preferences.ts'
import { createEditor } from '../settings/editor.ts'
import { Home, messages } from './Home.tsx'

/**
 * @param ctx - Active home statistics scope.
 * @param settings - Live preferences for home presentation.
 */
export function registerHome(ctx: Context, settings: Pick<PreferenceStore, 'getSnapshot' | 'subscribe' | 'save'>): void {
  ctx.inject(['slots', 'locale', 'sessions'], scope => {
    const { source, save } = createEditor(settings)
    const locale = 'olumi.home'
    scope.effect(() => scope.locale.register(locale, messages))
    scope.slots.inject('conversation.hero.footer', () => scope.slots.register({
      name: 'conversation.hero.footer', id: 'olumi-home', locale,
      inject: () => ({ hooks: { catalog: scope.sessions.list, preferences: source }, save }),
    }, Home))
  })
}
