/** Only the standalone new-session row contributes a directory picker. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { PreferenceStore } from '../settings/preferences.ts'
import { ComposerOptions } from './ComposerOptions.tsx'
import './workbench.css'

export { ComposerDirectory } from './ComposerDirectory.tsx'

const locale = 'olumi.composer'

/**
 * @param ctx - Presentation lifetime; disposing this scope also closes an open directory menu.
 * @param _settings - The template stays mounted across preference changes.
 */
export function registerComposer(ctx: Context, _settings?: PreferenceStore): void {
  ctx.inject(['slots', 'locale'], scope => {
    scope.effect(() => scope.locale.register(locale, {
      zh: { directory: '工作目录', defaultName: '默认工作区', defaultDirectory: '默认目录' },
      en: { directory: 'Working directory', defaultName: 'Default workspace', defaultDirectory: 'Default directory' },
    }))
    scope.slots.inject('conversation.hero.options', () => scope.slots.register({
      name: 'conversation.hero.options', id: 'olumi-directory', locale,
      children: { 'olumi.composer.directory': { kind: 'single', scope: 'root' } },
    }, ComposerOptions))
  })
}
