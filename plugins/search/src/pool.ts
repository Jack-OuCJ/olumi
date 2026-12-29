/** Preset instances sharing a local filesystem own the pool together. */
import { Context } from '@deepseek-ai/cordis'
import { Analyzer } from './analyzer.ts'
import { empty, type Page, type Request } from './answer.ts'
import type { Files } from './protocol.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /** Find a live owner within this application, not across host instances.
     * @mode bail
     * @param realm - Cordis file service isolation label.
     */
    'olumi-search/pool'(realm: symbol): Pool | undefined
  }
}

class Slot {
  analyzer: Analyzer | undefined
  timer: NodeJS.Timeout | undefined
  tail = Promise.resolve()
  owners = new Set<symbol>()
  count = 0

  async close() {
    clearTimeout(this.timer)
    const analyzer = this.analyzer
    this.analyzer = undefined
    await analyzer?.dispose()
  }
}

class Pool {
  private readonly slots = new Map<string, Slot>()
  private active = 0

  // Reserve before any directory walk. A waiting analyzer request still
  // retains a snapshot, so it holds this reservation until its job settles.
  reserve(): (() => void) | undefined {
    if (this.active >= 4) return
    this.active++
    return () => { this.active-- }
  }

  private async remove(key: string, slot: Slot) {
    if (this.slots.get(key) !== slot) return
    this.slots.delete(key)
    await slot.close()
  }

  async release(owner: symbol): Promise<void> {
    await Promise.all([...this.slots].map(async ([key, slot]) => {
      if (!slot.owners.delete(owner) || slot.owners.size) return
      await slot.tail
      if (!slot.owners.size) await this.remove(key, slot)
    }))
  }

  async run(owner: symbol, key: string, idle: number, files: Files, req: Request, python: boolean, signal: AbortSignal): Promise<Page> {
    signal.throwIfAborted()
    const existing = this.slots.get(key)
    if (!existing && this.slots.size >= 4) {
      const free = [...this.slots].find(([, slot]) => !slot.count)
      if (!free) return empty('not_ready', 'Analysis busy. Retry after another query finishes.')
      void this.remove(...free).catch(() => {})
    }
    const slot = existing ?? new Slot()
    this.slots.set(key, slot)
    clearTimeout(slot.timer)
    slot.owners.add(owner)
    slot.count++
    const job = slot.tail.then(async () => {
      signal.throwIfAborted()
      slot.analyzer ??= new Analyzer()
      try {
        const result = await slot.analyzer.run(files, req, python, signal)
        if (result.status === 'failed' || result.status === 'unavailable') await slot.close()
        return result
      } catch (error) {
        await slot.close()
        throw error
      }
    })
    const settle = () => {
      if (--slot.count === 0) {
        slot.timer = setTimeout(() => { void this.remove(key, slot).catch(() => {}) }, idle).unref()
      }
    }
    slot.tail = job.then(settle, settle)
    return job
  }
}

/** @param ctx - the search plugin's owning scope.
 * @returns a scoped analysis lease; disposing this scope cancels only its own requests.
 */
export function acquire(ctx: Context) {
  const realm = ctx[Context.isolate].fs
  if (!realm) throw new Error('Missing filesystem realm')
  const pool = ctx.bail('olumi-search/pool', realm) ?? new Pool()
  const users = new Map<object, { owner: symbol; controller: AbortController }>()
  async function release(agent: object) {
    const user = users.get(agent)
    if (!user) return
    users.delete(agent)
    user.controller.abort()
    await pool.release(user.owner)
  }
  ctx.on('olumi-search/pool', candidate => candidate === realm ? pool : undefined, { global: true })
  ctx.effect(() => async () => {
    await Promise.all([...users.keys()].map(release))
  })
  return {
    pool,
    user(agent: { ctx: Context }) {
      let user = users.get(agent)
      if (!user) {
        user = { owner: Symbol('search'), controller: new AbortController() }
        users.set(agent, user)
        agent.ctx.effect(() => () => release(agent), 'olumi-search.session')
      }
      return user
    },
  }
}
