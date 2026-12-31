/** Optional composer contribution. No images are requested at registration time. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PreferenceStore } from '../settings/preferences.ts'
import { ComposerMascot } from './ComposerMascot.tsx'

/**
 * @param ctx - Independent presentation scope owned by the feature switch.
 * @param settings - Live read-only user choices; a gesture never edits them.
 */
export function registerMascot(ctx: Context, settings: Pick<PreferenceStore, 'subscribe' | 'getSnapshot'>): void {
  ctx.inject(['slots', 'locale'], scope => {
    const locale = 'olumi.mascot'
    scope.effect(() => scope.locale.register(locale, {
      en: { claudegirl: 'Play with the young lady', knitgirl: 'Play with the warm tea girl', hint: 'Click or drag to play' },
      zh: { claudegirl: '和大小姐互动', knitgirl: '和暖茶少女互动', hint: '点击或拖动角色' },
    }))
    scope.slots.inject('conversation.input.dock', () => scope.slots.register({
      name: 'conversation.input.dock', id: 'olumi-mascot', order: 100, locale,
      inject: () => ({ hooks: { preferences: settings } }),
    }, ComposerMascot))
  })
}
