/**
 * The request handling every private route shares: the fence in front of the
 * user's own data, the method check, the bounded body read and the JSON answer.
 */
import type { DshContext, DshPeerScope, DshRequest, DshResponse } from './dsh.ts'

/** Private routes rely exclusively on webServer's authenticated owner lease. */
export function refusalOf(_ctx: DshContext, _req: DshRequest, peer?: DshPeerScope) {
  return peer?.principal?.kind === 'owner' && peer.signal?.aborted === false ? undefined : 403
}

/** Send one JSON response; `method === 'HEAD'` writes headers with no body. */
export function sendJson(res: DshResponse, status: number, payload: unknown, method?: string) {
  const body = Buffer.from(JSON.stringify(payload))
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.byteLength),
    'cache-control': 'no-store',
  })
  res.end(method === 'HEAD' ? undefined : body)
}

/** Answer a route failure without writing past already-sent response headers (D12). */
export function routeFailure(res: DshResponse, error: unknown) {
  if (res.headersSent) res.destroy()
  else sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
}

/** Send 405 with `Allow` for unsupported methods and report whether the request was refused. */
export function methodRefused(req: DshRequest, res: DshResponse, methods: string[]) {
  if (req.method !== undefined && methods.includes(req.method)) return false
  res.writeHead(405, { allow: methods.join(', ') })
  res.end()
  return true
}

/** Reject unauthenticated, non-owner and revoked requests. */
export function fenceRefused(ctx: DshContext, req: DshRequest, res: DshResponse, peer?: DshPeerScope) {
  const refused = refusalOf(ctx, req, peer)
  if (refused === undefined) return false
  sendJson(res, refused, { ok: false, error: 'forbidden' })
  return true
}

type BodyRead = { ok: true, body: Buffer } | { ok: false, reason: 'overflow' | 'error' }

/** Read a bounded body while distinguishing byte overflow from stream transport errors. */
function readBoundedBody(req: DshRequest, limit: number): Promise<BodyRead> {
  return new Promise<BodyRead>((settle) => {
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    req.on('data', (chunk: Buffer | string) => {
      if (done) return
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8')
      size += bytes.byteLength
      if (size > limit) {
        done = true
        settle({ ok: false, reason: 'overflow' })
        return
      }
      chunks.push(bytes)
    })
    req.on('end', () => {
      if (done) return
      done = true
      settle({ ok: true, body: Buffer.concat(chunks) })
    })
    req.on('error', () => {
      if (done) return
      done = true
      settle({ ok: false, reason: 'error' })
    })
  })
}

/** Read and parse a bounded JSON request body, answering 413 or 400 on refusal. */
export async function readJsonBody(
  req: DshRequest,
  res: DshResponse,
  limit: number,
): Promise<{ ok: true, value: unknown } | { ok: false }> {
  const read = await readBoundedBody(req, limit)
  if (!read.ok) {
    if (read.reason === 'overflow') {
      // An oversized body leaves its remainder unread: end the socket once the
      // 413 response finishes flushing, never before it.
      res.once('finish', () => req.destroy())
      sendJson(res, 413, { ok: false, error: 'request body too large' })
    } else if (!res.headersSent) {
      sendJson(res, 400, { ok: false, error: 'request body unreadable' })
    }
    return { ok: false }
  }
  try {
    return { ok: true, value: JSON.parse(read.body.toString('utf8')) }
  } catch {
    sendJson(res, 400, { ok: false, error: 'request body is not JSON' })
    return { ok: false }
  }
}
