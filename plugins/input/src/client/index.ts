/** Search and explicit selection behavior for the composer. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-input-trigger/client'
import { searchOrder, seedMode, waitingForHighlight } from './candidate-policy.ts'
import { ExplicitPrompt } from './explicit-prompt.ts'

/** The trigger service owns candidate requests and individual composer lifetimes. */
export const inject = ['inputTriggers']

/**
 * Install the policy for the lifetime of this plugin instance.
 * @param ctx - Browser plugin context.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.inputTriggers.registerPolicy({
    searchOrder,
    seedMode,
    waitingForHighlight,
    createSelection: () => new ExplicitPrompt(),
  }), 'olumi-input: candidate and selection policy')
}
