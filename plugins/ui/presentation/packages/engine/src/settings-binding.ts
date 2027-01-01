import { hostConfigForms } from './host-services'
import type { HostContext } from './host-types'
import type { HostConfigForm } from '../../contracts/src/services.ts'

/** Follow the built-in plugin's controller, never the injected child fiber's entry id. */
export interface SettingsBindingOptions {
  namespace: string
  adoptForm(value: Record<string, unknown>): void
}

/** The Host controller serializes writes from both the settings page and the presentation. */
export function createSettingsBinding(options: SettingsBindingOptions) {
  let form: HostConfigForm | undefined
  let unsubscribe: (() => void) | undefined
  let lifetime = 0
  // Keep a newer gesture visible while an earlier mutation is still settling.
  const held = new Map<string, { value: unknown, owner: symbol }>()
  const confirmed = new Map<string, { value: unknown, snapshot: ReturnType<HostConfigForm['getSnapshot']> }>()

  function read() {
    const snapshot = form?.getSnapshot()
    if (snapshot?.status !== 'ready' || !snapshot.value || typeof snapshot.value !== 'object') return
    const value: Record<string, unknown> = { ...snapshot.value }
    for (const [key, entry] of confirmed) {
      if (entry.snapshot !== snapshot) confirmed.delete(key)
      else value[key] = entry.value
    }
    for (const [key, entry] of held) value[key] = entry.value
    options.adoptForm(value)
  }

  function dispose() {
    lifetime++
    unsubscribe?.()
    unsubscribe = undefined
    form = undefined
    held.clear()
    confirmed.clear()
  }

  function adopt(ctx: HostContext) {
    const next = hostConfigForms(ctx)?.get(options.namespace) ?? undefined
    if (form === next) return form !== undefined
    dispose()
    form = next
    // get() loads the shared mirror and this subscription also follows late namespace availability.
    unsubscribe = form?.subscribe?.(read)
    read()
    return form !== undefined
  }

  async function save(patch: Record<string, unknown>, transportFailed?: () => void): Promise<boolean> {
    const bound = form
    const snapshot = bound?.getSnapshot()
    if (!bound || snapshot?.status !== 'ready' || !snapshot.value || snapshot.writable === false) return false
    const generation = lifetime
    const owner = Symbol()
    const ops = Object.entries(patch).map(([key, value]) => {
      held.set(key, { owner, value })
      return { op: 'set' as const, path: [key], value }
    })
    if (ops.length === 0) return true
    let accepted = false
    try {
      // Whole-record edits must not borrow a newer revision if a recovery
      // read completes between copying the operations and executing them.
      accepted = Object.hasOwn(patch, 'paletteSchemeOverrides') && snapshot.revision !== undefined
        ? await bound.mutate(ops, snapshot.revision)
        : await bound.mutate(ops)
      return accepted && lifetime === generation
    } catch {
      // A transport failure is not an acceptance. The caller exposes its normal retry path.
      transportFailed?.()
      return false
    } finally {
      if (lifetime === generation) {
        // Only the last request in a burst publishes the new Host mirror.
        // Retain the last acceptance underneath newer gestures, including
        // a subsequent transport failure that never refreshes the mirror.
        if (accepted && bound.getSnapshot() === snapshot) {
          for (const [key, value] of Object.entries(patch)) confirmed.set(key, { value, snapshot })
        }
        for (const [key, entry] of held) if (entry.owner === owner) held.delete(key)
        read()
      }
    }
  }

  return { read, adopt, save, dispose, revision: () => form?.getSnapshot().revision }
}
