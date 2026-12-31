import type { DshContext } from '../../engine/node/dsh.ts'

/** Live event tail used by the incremental usage, pricing and search folds. */
export interface HostLiveSession<Event = unknown> {
  id: string
  header?: { origin?: unknown }
  seq?: number
  snapshotEvents?(fromSeq?: number, toSeqExclusive?: number): readonly Event[]
}

export interface HostSessionsService<Entry> {
  get?(id: string): Entry | undefined
  list(): readonly Entry[]
}

export interface HostSessionPersistence<Snapshot> {
  list(): Promise<readonly Snapshot[]>
}

/** No general deletion or handle release: the workspace owns every deletion guard. */
export interface HostWorkspaceRegistry {
  deleteArchivedSession?(sessionId: string): Promise<readonly string[]>
}

export function liveSessionOf<Event = unknown>(ctx: DshContext, sessionId: string): HostLiveSession<Event> | null {
  const sessions = ctx.get('sessions') as HostSessionsService<HostLiveSession<Event>> | undefined
  return sessions?.get?.(sessionId) ?? null
}
