/** Public metadata from structured message sources, never prompt or result excerpts. */
import type { PanelContextDetail } from '../../contracts/src/session-panel.ts'
import type { PanelEvent, PanelHeader, PanelMessage } from './session-panel-event.ts'
import { panelArguments } from './session-panel-event.ts'
import { textTokens, toolSchemaTokens } from '../../contracts/src/tokens.ts'

const sensitive = new RegExp(
  'bearer|authorization|password|passwd|credential|secret|api[ _-]?key|token|private[ _-]?key|密钥|密码|凭证|令牌'
  + '|(?:^|[^a-z0-9])(?:sk|gh[pousr]|xox[baprs])[-_]|[a-z0-9]{28,}',
  'i',
)

function publicName(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,127}$/u.test(value) || sensitive.test(value)) return undefined
  return value
}

function purpose(value: unknown): string | undefined {
  if (typeof value !== 'string' || sensitive.test(value)) return undefined
  // Do not pass through links, paths, markup, configuration values or multiline text.
  if (!/^[\p{L}\p{N} .,!?，。；、：！？（）()_'’-]{1,240}$/u.test(value)) return undefined
  return value.trim() || undefined
}

/** Only inspect the committed schemas; never enumerate, activate or execute tools. */
export function priceTools(tools: PanelHeader['tools'], deferred?: readonly string[]) {
  const pending = new Set(deferred)
  const loaded: PanelContextDetail[] = []
  const later: PanelContextDetail[] = []
  let plain = 0
  let mcp = 0
  // A repeated declaration supersedes the earlier schema with the same public name.
  const declarations = new Map(tools?.map(tool => [tool.name, tool]))
  for (const tool of declarations.values()) {
    const waiting = deferred === undefined ? tool.deferLoading === true : pending.has(tool.name)
    if (!tool.name.startsWith('mcp__')) {
      if (!waiting) plain += toolSchemaTokens(tool)
      continue
    }
    const tokens = waiting ? undefined : toolSchemaTokens(tool)
    mcp += tokens ?? 0
    const match = /^mcp__(.+?)__(.+)$/.exec(tool.name)
    const source = publicName(match?.[1])
    const name = publicName(match?.[2])
    if (!source || !name) continue
    const description = purpose(tool.description)
    const detail: PanelContextDetail = { source, name, kind: 'mcp', ...(description && { description }) }
    if (tokens === undefined) later.push(detail)
    else loaded.push({ ...detail, tokens })
  }
  return { plain, mcp, loaded, later }
}

/** Retain only displayable summaries, even when the catalog contains private locators. */
export function skillCatalog(message: PanelMessage): Map<string, string> {
  const descriptions = new Map<string, string>()
  const entries = message.source?.entries
  if (!Array.isArray(entries)) return descriptions
  for (const entry of entries) {
    const name = publicName(entry?.name)
    const description = purpose(entry?.description)
    if (name && description) descriptions.set(name, description)
  }
  return descriptions
}

/** Match a skill result to its call; arbitrary tool text cannot declare a skill. */
export function loadedSkill(event: PanelEvent, calls: Map<string, string>): string | undefined {
  const data = event.data
  if (event.type === 'tool/call' && data?.name === 'skill' && typeof data.callId === 'string') {
    const name = publicName(panelArguments(data.arguments)?.name)
    if (name) calls.set(data.callId, name)
  }
  if (event.type === 'user/message' && data?.source?.kind === 'skill-invocation') return publicName(data.source.name)
  const message = data?.message
  const id = message?.source?.callId
  if (event.type !== 'tool/result' || typeof id !== 'string') return undefined
  const name = calls.get(id)
  calls.delete(id)
  if (!name || data?.error || message?.isError || !Array.isArray(message?.content)) return undefined
  const first = message.content[0]
  if (first?.type === 'text' && typeof first.text === 'string' && first.text.startsWith(`<skill_content name="${name}">`)) return name
  return undefined
}

/** Null retires a file. Missing shares mean the renderer did not identify individual sections. */
export interface MemoryUpdate {
  reset: boolean
  shares: Map<string, number | null | undefined>
}

/** Match the instruction renderer's headings against its structured source, not arbitrary paths in prose. */
export function memoryUpdate(message: PanelMessage): MemoryUpdate {
  const changes = message.source?.changes
  const shares: MemoryUpdate['shares'] = new Map()
  const update = { reset: message.source?.baseline === true, shares }
  if (!Array.isArray(changes)) return update
  const body = Array.isArray(message.content) ? message.content[0]?.text : undefined
  const weights = new Map<string, number>()
  let total = 0
  if (typeof body === 'string') {
    total = textTokens([body])
    const heading = /^(?:Instructions (?:from|removed)|(?:Additional|Updated) instructions from): (.+?)(?: on host ".*")?$/gm
    const sections = [...body.matchAll(heading)]
    for (const [index, match] of sections.entries()) {
      const path = match[1]
      const weight = textTokens([body.slice(match.index, sections[index + 1]?.index)])
      weights.set(path, weight)
    }
  }
  for (const change of changes) {
    if (typeof change?.path !== 'string') continue
    const path: string = change.path.replaceAll('\\', '/')
    // Only display paths explicitly published as project-relative Markdown. No filesystem lookups.
    if (path.length > 512 || !/\.md$/i.test(path) || !path.split('/').every(part => publicName(part))) continue
    if (change.action === 'remove') shares.set(path, null)
    else if (change.action === 'set' || change.action === 'replace') {
      const weight = weights.get(change.path)
      shares.set(path, weight !== undefined && total > 0 ? weight / total : undefined)
    }
  }
  return update
}
