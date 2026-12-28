/** Model menu shortcut and speed controls for the active composer. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type { ShortcutBinding, ShortcutCommandId } from '@deepseek-ai/dsh-client-shortcuts/client'
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-model-selection/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import { dictionaries } from './locales.ts'
import { resolveModelMenuShortcut } from './model-menu-shortcut.ts'
import { registerModelSpeed } from './model-speed-slots.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Model shortcut and speed menu copy. */
    olumiModels: keyof typeof dictionaries.zh
  }
}

/** Shortcut and model services may appear independently. */
export const inject = ['locale']

/**
 * Register each contribution while its owner is available.
 * @param ctx - Browser plugin scope.
 */
export function apply(ctx: Context): void {
  const ns = 'olumiModels'
  ctx.effect(() => ctx.locale.register(ns, dictionaries), 'olumi-models: dictionaries')
  const t = ctx.locale.bind(ns)
  ctx.inject(['shortcuts'], (scope) => {
    const modelMenuBinding: ShortcutBinding = { code: 'KeyM', modifiers: ['primary', 'alt', 'shift'] }
    scope.effect(() => scope.shortcuts.register({
      id: 'model.open' as ShortcutCommandId,
      label: () => t('shortcut.modelMenu'),
      aliases: ['model picker', 'select model', 'switch model'],
      defaults: {
        'desktop:macos': modelMenuBinding,
        'desktop:windows': modelMenuBinding,
        'desktop:linux': modelMenuBinding,
        'web:macos': modelMenuBinding,
        'web:windows': modelMenuBinding,
      },
      regions: ['page', 'editable'],
      modals: [],
      resolve: resolveModelMenuShortcut,
    }), 'olumi-models: model.open')
  })
  ctx.inject(['slots', 'modelDirectories'], (scope) => { registerModelSpeed(scope, ns) })
}
