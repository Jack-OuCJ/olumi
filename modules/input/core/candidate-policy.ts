/** Query-specific source priority and highlight ownership across menu refinements. */
import type { ArbitrateKey, InputTriggerSource } from '../types.ts'
import type { MenuState, TriggerHit } from './contract.ts'

function menuOrder(source: InputTriggerSource, searching: boolean): number {
  if (searching && source.searchOrder !== undefined) return source.searchOrder
  return source.order ?? 0
}

/**
 * Order menu groups without changing command precedence.
 * @param sources - Sources in registration order, which breaks priority ties.
 * @param trigger - Trigger whose groups to list.
 * @param searching - Use search priorities only for nonempty queries; otherwise use ordinary order.
 * @returns A sorted copy, leaving registration order intact for command matching.
 */
export function menuSources(
  sources: readonly InputTriggerSource[], trigger: string, searching = false,
): InputTriggerSource[] {
  return sources.filter(s => s.trigger === trigger)
    .sort((a, b) => menuOrder(a, searching) - menuOrder(b, searching))
}

/**
 * Decide when a query needs a fresh group roster.
 * @param prev - Menu before the new hit.
 * @param hit - Typed token replacing or refining the previous query.
 * @param roster - Sources in the new menu order.
 * @param launched - Whether the typed token replaces a single-source launcher.
 * @returns Initial highlight mode for fresh groups, or undefined to retain rows and selection.
 */
export function seedMode(
  prev: MenuState, hit: TriggerHit, roster: readonly InputTriggerSource[], launched: boolean,
): 'waiting' | 'default' | undefined {
  const searching = hit.query !== ''
  const hasSearchOrder = roster.some(source => source.searchOrder !== undefined)
  if (launched || !prev.open || prev.hit === null || prev.hit.trigger !== hit.trigger) {
    return searching && hasSearchOrder ? 'waiting' : 'default'
  }
  if (!hasSearchOrder) return undefined
  const reordered = searching !== Boolean(prev.hit.query)
  const fallback = prev.highlight !== null && prev.highlight.source !== roster[0]?.name
  if (reordered || (fallback && prev.highlightMode !== 'manual')) return 'waiting'
  return undefined
}

/**
 * Mark a navigation gesture only when it moves the selection.
 * @param state - Current menu.
 * @param target - Ready item reached by keyboard or pointer.
 * @returns The same menu for an unchanged row, otherwise a menu with a manual selection.
 */
export function manualHighlight(state: MenuState, target: NonNullable<MenuState['highlight']>): MenuState {
  const hl = state.highlight
  if (hl && hl.source === target.source && hl.index === target.index) return state
  return { ...state, highlight: target, highlightMode: 'manual' }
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
