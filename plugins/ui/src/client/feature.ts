/** Optional Cordis features keep their own subscriptions and unload independently. */
import type { Context, Fiber } from '@deepseek-ai/cordis'

/**
 * Re-enable only after the previous scope has released its registrations. A failed
 * activation is isolated by Cordis; toggling off and back on starts a fresh scope.
 * @param ctx - Parent plugin lifetime.
 * @param changes - Source notifying when activation conditions may have changed.
 * @param enabled - Current effective switch, including any runtime conflict.
 * @param start - Register a child fiber owned by the parent.
 */
export function bindFeature(
  ctx: Context, changes: { subscribe(listener: () => void): () => void }, enabled: () => boolean, start: () => Fiber,
): void {
  ctx.effect(() => {
    let active: Fiber | undefined
    let stopping: Promise<void> | undefined
    let disposed = false
    function update(): void {
      if (disposed || stopping) return
      if (enabled()) {
        active ??= start()
      } else if (active) {
        const previous = active
        active = undefined
        stopping = previous.dispose().then(() => {
          stopping = undefined
          update()
        })
      }
    }
    update()
    const unsubscribe = changes.subscribe(update)
    return async () => {
      disposed = true
      unsubscribe()
      await stopping
    }
  }, 'olumi-ui: bind optional feature')
}
