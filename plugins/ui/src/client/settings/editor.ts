/** Keep pending edits with their section, even if a different settings tab temporarily unmounts it. */
import type { Preferences } from '../../preferences.ts'
import type { SettingsSectionOptions } from './index.ts'

/** Migration metadata cannot be changed by an individual setting. */
export type Field = Exclude<keyof Preferences, 'migrationVersion' | 'presentationPaused'>
type Store = SettingsSectionOptions['store']
type Request = {
  id: symbol
  state: 'saving' | 'failed' | 'accepted'
  /** Earlier successful writes whose live configuration updates have not arrived yet. */
  echoes: readonly Preferences[Field][]
}
interface Snapshot {
  saved: ReturnType<Store['getSnapshot']>
  values: Readonly<Preferences>
  requests: Partial<Record<Field, Request>>
}

/**
 * @param store - Host mirror or an isolated source with the same write semantics.
 * @returns A field editor shared by all mounted instances of one section.
 */
export function createEditor(store: Store) {
  const listeners = new Set<() => void>()
  const initial = store.getSnapshot()
  let snapshot: Snapshot = { saved: initial, values: initial, requests: {} }

  function getSnapshot() {
    const saved = store.getSnapshot()
    if (saved === snapshot.saved) return snapshot
    const values = { ...saved }
    const requests: Snapshot['requests'] = {}
    // A newer Host value supersedes the draft for that field only.
    if (saved.resetKey === snapshot.saved.resetKey) {
      for (const key of Object.keys(snapshot.requests) as Field[]) {
        const request = snapshot.requests[key]!
        if (saved[key] !== snapshot.saved[key]) {
          const echo = request.echoes.indexOf(saved[key])
          if (echo < 0) continue
          requests[key] = { ...request, echoes: request.echoes.slice(echo + 1) }
        } else {
          requests[key] = request
        }
        Object.assign(values, { [key]: snapshot.values[key] })
      }
    }
    snapshot = { saved, values, requests }
    return snapshot
  }

  function subscribe(listener: () => void) {
    listeners.add(listener)
    const stop = store.subscribe(listener)
    return () => { listeners.delete(listener); stop() }
  }

  function publish(key: Field, value: Preferences[Field], request?: Request) {
    const requests = { ...snapshot.requests }
    if (request) requests[key] = request
    else delete requests[key]
    snapshot = { ...snapshot, values: { ...snapshot.values, [key]: value }, requests }
    for (const listener of listeners) listener()
  }

  async function save<K extends Field>(key: K, value: Preferences[K]) {
    const { saved, values, requests } = getSnapshot()
    const prior = requests[key]
    if (prior?.state === 'saving') return
    if (value === values[key] && prior?.state !== 'failed') return
    const echoes = prior?.state === 'accepted' ? [...prior.echoes, values[key]] : prior?.echoes ?? []
    if (prior?.state === 'failed' && value === (echoes.at(-1) ?? saved[key])) {
      publish(key, value, echoes.length ? { ...prior, state: 'accepted', echoes: echoes.slice(0, -1) } : undefined)
      return
    }
    const request: Request = { id: Symbol(), state: 'saving', echoes }
    publish(key, value, request)
    let state: Request['state'] = 'accepted'
    try {
      await store.save({ [key]: value })
    } catch {
      state = 'failed'
    }
    // The Host can publish before or after resolving the write. Only the original request may settle here.
    const current = getSnapshot().requests[key]
    if (current?.id === request.id) publish(key, value, { ...current, state })
  }

  return { source: { getSnapshot, subscribe }, save }
}
