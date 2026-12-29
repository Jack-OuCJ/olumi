/** Selection, filtering and pagination shared by native and programmatic queries. */
import { posix } from 'node:path'
import type { Answer, Declaration, Files, Query, Span } from './protocol.ts'

/** Parameters after tool schema and combination checks. */
export interface Request {
  tool: string
  path: string
  scope: string
  prefix: string
  name: string | undefined
  pattern: string | undefined
  language: string | undefined
  depth: number | undefined
  from: number | undefined
  to: number | undefined
  offset: number
  limit: number
  maxBytes: number
  body: number | undefined
  query?: Query
}

type Row = Record<string, string | number | boolean>

/** A bounded response, including all continuation metadata. */
export type Page = {
  status: string
  scope: string
  results: Row[]
  truncated: boolean
  reason?: string
  next_offset?: number
  next_body_offset?: number
}

/** @param status - non-success state.
 * @param reason - actionable, sanitized explanation.
 * @param scope - authorized path, if available.
 * @returns a response without partial results.
 */
export function empty(status: string, reason: string, scope = ''): Page {
  return { status, scope, results: [], truncated: false, reason }
}

function fits(value: Page, cap: number) {
  return Buffer.byteLength(JSON.stringify(value)) <= cap
}

function page(req: Request, items: Row[], status: string, body?: string): Page {
  if (req.offset > 0 && req.offset >= items.length) return empty('retry', 'Results changed. Restart at offset 0.', req.scope)
  const result: Page = { status, scope: req.scope, results: [], truncated: false }
  const tooLarge = () => empty('too_large', 'Output limit exceeded. Narrow the query or use read.')
  for (const row of items.slice(req.offset, req.offset + req.limit)) {
    result.results.push(row)
    result.truncated = req.offset + result.results.length < items.length
    if (result.truncated) result.next_offset = req.offset + result.results.length
    else delete result.next_offset
    if (!fits(result, req.maxBytes)) {
      result.results.pop()
      if (!result.results.length) return tooLarge()
      result.truncated = true
      result.next_offset = req.offset + result.results.length
      break
    }
  }
  const row = result.results[0]
  if (body !== undefined && row && result.results.length === 1) {
    const start = req.body ?? 0
    if (start >= body.length || /[\uDC00-\uDFFF]/u.test(body.charAt(start))) return empty('invalid', 'Use the returned next_body_offset.')
    row.body_offset = start
    const take = (end: number) => {
      row.body = body.slice(start, end)
      result.truncated = end < body.length
      if (result.truncated) result.next_body_offset = end
      else delete result.next_body_offset
      return fits(result, req.maxBytes)
    }
    let lo = start, hi = Math.min(body.length, start + req.maxBytes)
    if (!take(hi)) {
      while (lo + 1 < hi) {
        const mid = Math.floor((lo + hi) / 2)
        if (take(mid)) lo = mid
        else hi = mid
      }
      hi = lo
    }
    if (hi < body.length && /[\uDC00-\uDFFF]/u.test(body.charAt(hi))) hi--
    if (hi <= start || !take(hi)) return tooLarge()
  }
  return fits(result, req.maxBytes) ? result : tooLarge()
}

function snippet(text: string, span: Span, starts: number[]) {
  const first = starts[span.line - 1], last = starts[span.endLine - 1]
  if (first === undefined || last === undefined) throw new Error('Invalid syntax span')
  const start = first + span.column - 1
  const end = last + span.endColumn - 1
  return { snippet: text.slice(start, Math.min(start + 240, end)).toWellFormed(), snippetTruncated: end - start > 240 }
}

/** @param req - validated request.
 * @param files - current authorized project contents, indexed by project-relative path.
 * @param answer - semantic results for position-based operations only.
 * @returns deduplicated positions, with source only for a single selected declaration.
 */
export async function format(req: Request, files: Files, answer?: Answer): Promise<Page> {
  const display = (path: string) => posix.join(req.prefix, path)
  if (answer && answer.status !== 'ok') return empty(answer.status, answer.reason ?? 'Retry or use grep and read.', req.scope)
  const hits = (answer?.hits ?? []).filter(hit => files.has(hit.path))
  if (req.tool === 'code_references' || req.tool === 'code_diagnostics') {
    const rows = new Map<string, Row>()
    for (const hit of hits) {
      if (hit.kind === 'diagnostic' && (hit.path !== req.path || hit.endLine < (req.from ?? 1) || hit.line > (req.to ?? Infinity))) continue
      const row = { ...hit, path: display(hit.path) }
      rows.set(hit.kind === 'diagnostic' ? JSON.stringify(row) : JSON.stringify([hit.path, hit.line, hit.column]), row)
    }
    const items = [...rows.values()].sort((a, b) => String(a.path).localeCompare(String(b.path))
      || Number(a.line) - Number(b.line) || Number(a.column) - Number(b.column))
    if (req.tool === 'code_references' && !items.length) return empty('no_results', 'No resolved locations in this project. Try the declaration position.', req.scope)
    return page(req, items, 'ok')
  }
  const { declarations, matches } = await import('./syntax.ts')
  const rows: Row[] = []
  if (req.pattern !== undefined) {
    try {
      matches(`pattern.${req.language}`, '', req.pattern)
      for (const [path, text] of files) {
        const starts = [0]
        for (const match of text.matchAll(/\n/gu)) starts.push(match.index + 1)
        for (const span of matches(path, text, req.pattern)) {
          rows.push({ ...span, path: display(path), ...snippet(text, span, starts) })
          if (rows.length > req.offset + req.limit) return page(req, rows, 'ok')
        }
      }
    } catch (error) {
      if (error instanceof SyntaxError) return empty('invalid_pattern', 'Use one valid expression or statement with $X or $$$ARGS.', req.scope)
      throw error
    }
    return page(req, rows, rows.length ? 'ok' : 'no_results')
  }
  const selected = new Map<string, Declaration>()
  function add(item: Declaration) {
    selected.set(JSON.stringify([item.path, item.line, item.column]), item)
  }
  if (answer) {
    for (const hit of hits) {
      const found = declarations(hit.path, files.get(hit.path) ?? '').find(d => d.line === hit.line && d.column === hit.column)
      if (!found) return empty('unsupported', 'No precise declaration boundary. Inspect the source with read.', req.scope)
      add(found)
    }
  } else {
    for (const [path, text] of files) {
      for (const item of declarations(path, text)) {
        if (req.depth !== undefined && item.depth >= req.depth) continue
        if (req.name && item.name !== req.name && item.qualifiedName !== req.name) continue
        add(item)
      }
      if (selected.size > req.offset + req.limit) break
    }
  }
  let body: string | undefined
  for (const { start, end, ...item } of selected.values()) {
    if (req.body !== undefined && selected.size === 1) body = files.get(item.path)?.slice(start, end)
    rows.push({ ...item, path: display(item.path) })
  }
  if (!rows.length) return empty('no_results', 'No declaration in scope. Try code_outline or grep.', req.scope)
  return page(req, rows, req.tool === 'code_symbol' && rows.length > 1 ? 'ambiguous' : 'ok', body)
}
