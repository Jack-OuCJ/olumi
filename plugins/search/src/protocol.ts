/** Project-relative paths. Lines and UTF-16 columns start at one; ends are exclusive. */
export interface Span { path: string; line: number; column: number; endLine: number; endColumn: number }

/** Identifier location plus the exact declaration slice (zero-based UTF-16). */
export interface Declaration extends Span {
  name: string
  qualifiedName: string
  kind: string
  container: string
  signature: string
  depth: number
  start: number
  end: number
}

/** A single request against an authorized project snapshot. */
export interface Query {
  action: 'definition' | 'references' | 'implementations' | 'diagnostics'
  path: string
  line: number
  column: number
}

/** Location reported by a language service. */
export interface Hit extends Span {
  kind: 'definition' | 'reference' | 'implementation' | 'diagnostic'
  severity?: string
  source?: string
  code?: string | number
  message?: string
}

/** Only a completed query can report zero diagnostics. */
export interface Answer {
  status: 'ok' | 'unsupported' | 'not_ready' | 'unavailable' | 'failed'
  hits: Hit[]
  reason?: string
}

/** No service receives a path to the real worktree. */
export type Files = ReadonlyMap<string, string>

/** One serial analyzer per project, language and authority. */
export interface Backend {
  query(files: Files, q: Query, signal: AbortSignal): Promise<Answer>
  dispose(): void | Promise<void>
}
