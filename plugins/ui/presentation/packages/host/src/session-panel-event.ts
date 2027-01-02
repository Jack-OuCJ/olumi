/**
 * The session log events the panel's context and outputs folds read (D113), in
 * the members they read, and the tool-call arguments as the log records them.
 */

export interface PanelMessage {
  role?: string
  content?: unknown
  source?: {
    callId?: unknown
    kind?: string
    form?: string
    name?: unknown
    entries?: readonly { name?: unknown; description?: unknown }[]
    baseline?: true
    changes?: readonly { path: string; action: 'set' | 'replace' | 'remove' }[]
  }
  isError?: boolean
}

/** Model-facing fields of a committed request. Parameter schemas never cross the panel route. */
export interface PanelHeader {
  tools?: readonly { name: string; description?: string; deferLoading?: true }[]
  config: { provider: string; model: string; maxTokens?: number }
}

export interface PanelEvent {
  type?: string
  seq?: number
  time?: number
  surfaceOp?: 'append' | { startSeq: number; endSeq: number }
  data?: PanelMessage & {
    header?: PanelHeader
    usage?: unknown
    provider?: string
    model?: string
    contextWindow?: number
    targets?: readonly { seq: number; imageIndexes: readonly number[] }[]
    files?: readonly { path?: unknown }[]
    callId?: unknown
    name?: unknown
    arguments?: unknown
    message?: PanelMessage
    error?: unknown
  }
}

/** Invalid recorded arguments belong to a failed call and carry no usable fields. */
export function panelArguments(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'string' || value === '') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    // A partial or failed call may persist arguments that never parsed (D12).
    return null
  }
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
}
