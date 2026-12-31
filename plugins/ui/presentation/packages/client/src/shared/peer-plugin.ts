import { subscribeMutations } from '../../../engine/src/bus.ts'
import { notifyEnvironmentChange } from '../core/prefs'
import { notifyAll } from '../../../engine/src/notify.ts'
import type { PeerPlugin } from '../core/feature'

/**
 * Other plugins that own behaviour this skin also carries. dsh-chat-ux owns the
 * ported chat interactions (D74). The fixed boot list covers startup; each plugin's
 * live stylesheet covers later mounts and hot reloads.
 */
interface PeerMarks {
  /** The plugin's id, as its entry appears in the boot list. */
  entry: string
  /** Whether its browser half has its stylesheet mounted right now. */
  live(): boolean
}

const PEERS: Readonly<Record<PeerPlugin, PeerMarks>> = {
  'dsh-chat-ux': { entry: 'dsh-chat-ux', live: () => document.getElementById('dsh-chat-ux-style') !== null },
}
const PEER_PLUGINS = Object.keys(PEERS) as PeerPlugin[]

/** The boot list's answer for each plugin, read once: the list is fixed for the page's life. */
const entrySeen = new Map<PeerPlugin, boolean>()
/** The answers the last announcement carried; empty before the first one. */
const announced = new Map<PeerPlugin, boolean>()
/** Who hears about any answer changing. */
const peerListeners: (() => void)[] = []
/** Stops the head watch; set while at least one listener is subscribed. */
let stopHeadWatch: (() => void) | null = null

function matchesBootEntry(id: string, name: string): boolean {
  return id === name || id.endsWith('/' + name) || id.startsWith(name + '@') || id.includes('/' + name + '@') || id.endsWith(':' + name) || id.includes(':' + name + '@')
}

/** Whether the boot list names this plugin's entry. */
function bootListNames(plugin: PeerPlugin) {
  const seen = entrySeen.get(plugin)
  if (seen !== undefined) return seen
  const entries = window.__DSH_BOOT__?.entries
  const target = PEERS[plugin].entry
  const named = Array.isArray(entries)
    && entries.some(entry => typeof entry?.id === 'string' && matchesBootEntry(entry.id, target))
  entrySeen.set(plugin, named)
  return named
}

/** Whether a plugin that owns behaviour this skin also carries is on the page right now. */
export function peerPresent(plugin: PeerPlugin) {
  return PEERS[plugin].live() || bootListNames(plugin)
}

/** Every plugin's answer, written into `announced`; true when any of them changed. */
function announce() {
  let changed = false
  for (const plugin of PEER_PLUGINS) {
    const present = peerPresent(plugin)
    if (announced.get(plugin) === present) continue
    announced.set(plugin, present)
    changed = true
  }
  return changed
}

/** Ignore unrelated changes to head content. */
export function checkPeerPresence() {
  if (!announce()) return
  notifyAll(peerListeners)
  // The features that stand down by reading a preference hear about it
  // through the stream they already subscribe to; the one that claims seat
  // keys registers again on its own subscription above.
  notifyEnvironmentChange()
}

/** The first subscriber starts the head watch and the last stops it. A listener reads `peerPresent` for the plugin it cares about. */
export function subscribePeerPresence(listener: () => void) {
  peerListeners.push(listener)
  if (stopHeadWatch === null) {
    stopHeadWatch = subscribeMutations(document.head, { childList: true, attributes: true, attributeFilter: ['id', 'data-plugin'], subtree: true }, checkPeerPresence)
    announce()
  }
  return () => {
    const at = peerListeners.indexOf(listener)
    if (at >= 0) peerListeners.splice(at, 1)
    if (peerListeners.length > 0 || stopHeadWatch === null) return
    stopHeadWatch()
    stopHeadWatch = null
  }
}
