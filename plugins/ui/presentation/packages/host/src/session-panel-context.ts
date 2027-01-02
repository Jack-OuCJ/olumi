/** The context window's composition, folded from the session log's own surface (D113, D104).
 *
 * Every part is priced from the content the host sends — the retained messages, the
 * request header's tool definitions, the system prompt — by the shared estimator in
 * packages/contracts/src/tokens.ts, so one yardstick prices every part and the parts
 * split the provider's own occupancy reading by their true sizes rather than by a
 * flat characters-per-token rate.
 *
 * Price each block once on arrival. At publication, split each live meter node's
 * route-specific price among its blocks. Prepared logs use the retained estimates.
 *
 * The categories follow the block form first and the producer attribution second
 * (D104): reasoning, tool-call and attachment blocks are extracted from whatever
 * message carries them; reasoning includes only explicitly priced reasoning blocks; every
 * other carrier's remaining text routes by source — skill content to skills, attributed
 * injections to injection, the unattributed conversation to conversation. The system
 * prompt keeps every surviving prompt; tool definitions and the MCP proxy's are priced
 * from the request header.
 */
import type { PanelContext, PanelContextDetail, PanelContextKind, PanelContextPart, PanelContextProjections } from '../../contracts/src/session-panel.ts'
import { messageBlockParts } from '../../contracts/src/tokens.ts'
import { loadedSkill, memoryUpdate, priceTools, skillCatalog, type MemoryUpdate } from './session-panel-details.ts'
import type { PanelEvent, PanelHeader, PanelMessage } from './session-panel-event.ts'

/** Host-only response from the same routed meter used by explicit compaction. */
export interface PanelPressure {
  provider: string
  model: string
  window: number
  header: PanelHeader
  deferred: readonly string[]
  /** True only when the selected route explicitly replaces images with text. */
  projectsImagesToText?: boolean
  measurement: {
    logRevision: number
    totalTokens: number
    nodes: readonly { seq: number; tokens: number }[]
  }
}

/** The kinds a retained message contributes to; tools and mcp come from the request header. */
type MessageKind = Exclude<PanelContextKind, 'tools' | 'mcp'>

/** The order the parts are published in. */
const KIND_ORDER: readonly PanelContextKind[] = ['system', 'tools', 'mcp', 'skills', 'conversation', 'reasoning', 'tool-call', 'tool-result', 'attachment', 'injection']

/** One retained message's contributions by kind, kept so a replacement can retire them. */
interface PanelContextNode {
  contributions: Partial<Record<MessageKind, number>>
  textOnly?: Partial<Record<MessageKind, number>>
  skill?: string
  catalog?: Map<string, string>
  memory?: MemoryUpdate
  omitted?: Set<number>
  notice?: 'tool-result' | 'injection'
}

/** Kept per session with the panel's event cursor. */
export interface PanelContextState {
  /** Every retained message's contributions, by the sequence its surface entry carries. */
  nodes: Map<number, PanelContextNode>
  skillCalls: Map<string, string>
  /** What the latest request header's tool definitions cost, the MCP proxy's apart. */
  tools: ReturnType<typeof priceTools>
  /** The route the latest request was sent to, when the header names it. */
  provider: string
  model: string
  /** Prepared logs have no live meter. Use the projection only after a sample for this header. */
  sampled: boolean
  capacity?: { provider?: string; model?: string; contextWindow?: number }
  /** Output tokens the latest request reserved for itself, or null when the header states none. */
  reservedOutput: number | null
}

export function createPanelContext(): PanelContextState {
  return {
    nodes: new Map(),
    skillCalls: new Map(),
    tools: priceTools([]),
    provider: '',
    model: '',
    sampled: false,
    reservedOutput: null,
  }
}

/** The source whose text a message's non-attachment blocks route to (D104). */
type SourceKind = 'system' | 'assistant' | 'skills' | 'tool-result' | 'injection' | 'conversation'

/**
 * The source kind of one event's message, or null when the event carries no model-visible
 * message. The producer attribution decides: a skill invocation and a skill body are skills;
 * a catalog, an instruction file and any other attributed injection (a runtime
 * context, a subagent relay, a job notice) are injection; what carries no attribution is the
 * conversation. The assistant is split by block form rather than routed as one source.
 */
function kindOf(event: PanelEvent, message: PanelMessage): SourceKind | null {
  switch (event.type) {
    case 'system/message':
      return 'system'
    case 'assistant/message':
      return 'assistant'
    case 'tool/result':
      return 'tool-result'
    case 'developer/message':
      return 'injection'
    case 'user/message': {
      const source = message.source
      if (source?.kind === 'skill-invocation') return 'skills'
      // A real user turn carries either no attribution or the host's own `user` kind.
      if (source?.kind !== undefined && source.kind !== '' && source.kind !== 'user') return 'injection'
      if (source?.form !== undefined) return 'injection'
      return 'conversation'
    }
    default:
      return null
  }
}

/**
 * One message's contributions by context kind (D104). Attachments are extracted first from
 * any carrier; the assistant's text, calls and reasoning split apart; every other
 * carrier's remaining text (including any unknown blocks) routes to its source kind.
 */
function contributionsOf(event: PanelEvent, message: PanelMessage, skill?: string): Partial<Record<MessageKind, number>> | null {
  const source = skill ? 'skills' : kindOf(event, message)
  if (source === null) return null
  const parts = messageBlockParts(message)
  const out: Partial<Record<MessageKind, number>> = {}
  const add = (kind: MessageKind, tokens: number) => { if (tokens > 0) out[kind] = (out[kind] ?? 0) + tokens }
  if (source === 'assistant') {
    add('conversation', parts.text)
    add('tool-call', parts.toolCall)
    add('reasoning', parts.reasoning)
  } else {
    add(source, parts.text + parts.reasoning + parts.toolCall)
  }
  add('attachment', parts.attachment)
  // Role framing follows an actual block, including when there is no text at all.
  const first = (Object.keys(out) as MessageKind[])[0]
  add(first ?? 'injection', parts.other)
  return out
}

/**
 * Fold one batch of session events into the context composition.
 *
 * @param state - the session's kept context state.
 * @param events - the events that arrived since the last fold, oldest first.
 * @param history - same observation's positional log; used only to reprice an offloaded image's node.
 */
export function foldPanelContext(state: PanelContextState, events: readonly PanelEvent[], history: readonly PanelEvent[] = events) {
  let latestTools: PanelHeader['tools']
  for (const event of events) {
    const data = event.data
    if (event.type === 'image/offload') {
      for (const target of data?.targets ?? []) {
        const node = state.nodes.get(target.seq)
        const source = history[target.seq]
        const message = source?.data?.message ?? source?.data
        if (!node || !source || !Array.isArray(message?.content)) continue
        const omitted = node.omitted ??= new Set<number>()
        for (const index of target.imageIndexes) omitted.add(index)
        let index = 0
        const content = message.content.filter(block => block.type !== 'image' || !omitted.has(index++))
        // Only the request's textual omission notice remains for an image-only message.
        if (content.length === 0) node.notice = source.type === 'tool/result' ? 'tool-result' : 'injection'
        else node.contributions = contributionsOf(source, { ...message, content }, node.skill) ?? {}
      }
      continue
    }
    if (event.type === 'request/context') {
      state.capacity = data
      state.sampled = false
    }
    if (event.type === 'assistant/message' && data?.usage !== undefined) state.sampled = true
    if (event.type === 'request/header') {
      const tools = data?.header?.tools
      latestTools = Array.isArray(tools) ? tools : []
      const config = data?.header?.config
      state.sampled = false
      state.provider = config?.provider ?? ''
      state.model = config?.model ?? ''
      state.reservedOutput = typeof config?.maxTokens === 'number' && Number.isFinite(config.maxTokens) && config.maxTokens > 0
        ? config.maxTokens
        : null
      continue
    }
    if (data === undefined || event.seq === undefined) continue
    const message = data.message ?? data
    const skill = loadedSkill(event, state.skillCalls)
    const contributions = contributionsOf(event, message, skill)
    if (contributions === null) continue
    const node: PanelContextNode = { contributions }
    if (Array.isArray(message.content) && message.content.some(block => block.type === 'image')) {
      // Match the LLM's textOnlyImageText before adapter dispatch. Keep only the weights,
      // so switching routes never changes the durable image or exposes its identifier.
      const content = message.content.map((block) => {
        if (block.type !== 'image') return block
        const digest = String(block.attachment?.attachmentId).slice('sha256:'.length, 'sha256:'.length + 8)
        return { type: 'text', text: `[image omitted because this model accepts text only; attachment sha256:${digest}]` }
      })
      node.textOnly = contributionsOf(event, { ...message, content }, skill) ?? contributions
    }
    if (skill) node.skill = skill
    if (message.source?.kind === 'skill-catalog') node.catalog = skillCatalog(message)
    if (message.source?.kind === 'agent-instructions') node.memory = memoryUpdate(message)
    const operation = event.surfaceOp
    if (operation === undefined || operation === 'append') state.nodes.set(event.seq, node)
    else {
      // A replacement takes the original position, not the newest seq's position.
      const ordered = [...state.nodes]
      const first = ordered.findIndex(([seq]) => seq === operation.startSeq)
      const last = ordered.findIndex(([seq]) => seq === operation.endSeq)
      if (first < 0 || last < first) throw new Error('invalid session panel replacement range')
      ordered.splice(first, last - first + 1, [event.seq, node])
      state.nodes = new Map(ordered)
    }
  }
  if (latestTools) state.tools = priceTools(latestTools)
}

/**
 * Publish the composition against the provider's own occupancy reading.
 *
 * Allocate the measured total once, without display rounding.
 *
 * @param projections - the host's projection values for the session.
 * @param state - the folded context composition.
 * @param thresholdTokens - where automatic compaction fires, or null while the host
 *   states no policy (D100).
 * @param live - the matching live measurement, absent for archived observations.
 * @returns the panel's context value, or null while the host reports no occupancy.
 */
export function panelContextOf(
  projections: PanelContextProjections,
  state: PanelContextState,
  thresholdTokens: number | null = null,
  live?: PanelPressure,
): PanelContext | null {
  const pressure = projections.contextPressure
  const used = live ? live.measurement.totalTokens : pressure?.projectedTokens
  const window = live ? live.window : pressure?.contextWindow
  const next = projections.modelSelection?.next
  if (!state.provider || !state.model || (next && (next.provider !== state.provider || next.model !== state.model))) return null
  if (!live && (!state.sampled || state.capacity?.contextWindow !== window
    || state.capacity?.provider !== state.provider || state.capacity.model !== state.model)) return null
  if (used === undefined || window === undefined || !Number.isFinite(used) || used < 0
    || !Number.isFinite(window) || window <= 0) return null
  const reading: PanelContext = {
    used, window, parts: [], estimated: true, provider: state.provider, model: state.model,
    ...(thresholdTokens !== null && thresholdTokens > 0 ? { compaction: { thresholdTokens } } : {}),
  }
  const tools = live ? priceTools(live.header.tools, live.deferred) : state.tools
  const counts: Record<PanelContextKind, number> = {
    system: 0, tools: tools.plain, mcp: tools.mcp, skills: 0, conversation: 0,
    reasoning: 0, 'tool-call': 0, 'tool-result': 0, attachment: 0, injection: 0,
  }
  const loaded = new Map<string, number>()
  const memory = new Map<string, PanelContextDetail>()
  let catalog: Map<string, string> | undefined
  const prices = live?.measurement.nodes ?? Array.from(state.nodes.keys(), seq => ({ seq, tokens: undefined }))
  for (const { seq, tokens } of prices) {
    const node = state.nodes.get(seq)
    if (!node) return reading
    const projected = live?.projectsImagesToText === true ? node.textOnly : undefined
    if (node.notice && !projected) {
      if (tokens === undefined) return reading
      counts[node.notice] += tokens
      continue
    }
    const contributions = projected ?? node.contributions
    const base = Object.values(contributions).reduce((sum, weight) => sum + weight, 0)
    if (base === 0) continue
    const scale = tokens === undefined ? 1 : tokens / base
    for (const kind of Object.keys(contributions) as MessageKind[]) counts[kind] += (contributions[kind] ?? 0) * scale
    if (node.catalog) catalog = node.catalog
    if (node.skill) loaded.set(node.skill, (loaded.get(node.skill) ?? 0) + (contributions.skills ?? 0) * scale)
    if (node.memory) {
      if (node.memory.reset) memory.clear()
      for (const [name, share] of node.memory.shares) {
        if (share === null) memory.delete(name)
        else {
          const detail: PanelContextDetail = { name, kind: 'injection' }
          if (share !== undefined && contributions.injection) detail.tokens = contributions.injection * scale * share
          memory.set(name, detail)
        }
      }
    }
  }
  const total = Object.values(counts).reduce((sum, tokens) => sum + tokens, 0)
  if (total === 0 && used > 0) return reading
  const scale = total === 0 ? 0 : used / total
  const parts: PanelContextPart[] = KIND_ORDER.map(kind => ({ kind, tokens: counts[kind] * scale }))
  for (const detail of memory.values()) if (detail.tokens !== undefined) detail.tokens *= scale
  const skills: PanelContextDetail[] = []
  for (const [name, price] of loaded) {
    const description = catalog?.get(name)
    skills.push({ name, kind: 'skills', ...(description && { description }), tokens: price * scale })
  }
  const mcp = tools.loaded.map(({ tokens, ...detail }) => ({
    ...detail, ...(tokens !== undefined && { tokens: tokens * scale }),
  }))
  return {
    ...reading,
    parts,
    details: { skills, memory: [...memory.values()], mcp, deferred: tools.later },
  }
}
