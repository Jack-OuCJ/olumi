/** Query-specific source priority and highlight ownership across menu refinements. */
import type { ArbitrateKey, InputTriggerSource, MenuState, TriggerHit } from '@deepseek-ai/dsh-client-input-trigger/client'

/**
 * @param source - Registered candidate source.
 * @returns Whether it supplies literal slash skill references.
 */
export function isSkill(source: InputTriggerSource): boolean {
  return source.trigger === '/' && source.name === 'skill'
}

/**
 * @param source - Registered candidate source.
 * @returns The source's explicit priority, the skill priority, or undefined for ordinary order.
 */
export function searchOrder(source: InputTriggerSource): number | undefined {
  if (source.searchOrder !== undefined) return source.searchOrder
  return isSkill(source) ? -1 : undefined
}

/**
 * Decide when a query needs a fresh group roster.
 * @param prev - Menu before the new hit.
 * @param hit - Typed token replacing or refining the previous query.
 * @param roster - Sources in the new menu order.
 * @param fresh - Whether the controller needs a new roster regardless of priority.
 * @returns Initial highlight mode for fresh groups, or undefined to retain rows and selection.
 */
export function seedMode(
  prev: MenuState, hit: TriggerHit, roster: readonly InputTriggerSource[], fresh: boolean,
): 'waiting' | 'default' | undefined {
  const searching = hit.query !== ''
  const hasSearchOrder = roster.some(source => searchOrder(source) !== undefined)
  if (fresh || prev.hit === null) {
    return searching && hasSearchOrder ? 'waiting' : 'default'
  }
  if (!hasSearchOrder) return undefined
  const reordered = searching !== Boolean(prev.hit.query)
  const fallback = prev.highlight !== null && prev.highlight.source !== roster[0]?.name
  if (reordered || (fallback && prev.highlightMode !== 'manual')) return 'waiting'
  return undefined
}

/**
 * Prevent submission while higher-priority candidates are pending.
 * @param state - Open menu outside IME composition.
 * @param key - Intercepted key.
 * @returns Whether to consume the key without picking or submitting.
 */
export function waitingForHighlight(state: MenuState, key: ArbitrateKey): boolean {
  return state.highlightMode === 'waiting' && (key === 'enter' || key === 'tab')
}
