/** Custom roles participate in the Subagent model form's single save. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-settings-subagent/client'
import { roleCopy, type SubagentRoleLocaleKey } from './locales/roles.ts'
import { SubagentRoleFields } from './SubagentRoleFields.tsx'
import { SubagentRoleEditor } from './subagent-role-editor.ts'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Custom subagent role editor. */
    'olumi.agents': SubagentRoleLocaleKey
  }
}

/** Client services required for the editor and its draft. */
export const inject = ['slots', 'locale', 'subagentModelForm']

/**
 * Mount the editor and its draft for exactly one model-fields slot lifetime.
 * @param ctx - Browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register('olumi.agents', roleCopy), 'olumi-agents: dictionaries')
  ctx.slots.inject('settings.subagent.model-fields', function* () {
    const { draft, dispose } = ctx.subagentModelForm.register(form => new SubagentRoleEditor(form))
    yield dispose
    const face = { hooks: { roleDraft: draft.store }, roleActions: draft.actions() }
    yield ctx.slots.register({
      name: 'settings.subagent.model-fields', locale: 'olumi.agents', inject: () => face,
    }, SubagentRoleFields)
  })
}
