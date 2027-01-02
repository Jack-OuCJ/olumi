/** Authenticated routes shared with the active olumi-ui Client. */
import { readdirSync, realpathSync, statSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import modelDescriptions from '../../client/data/model-descriptions.json' with { type: 'json' }
import { PACKAGE_NAME } from '../../contracts/src/package.ts'
import { HOME_LAYOUT_STUDIO, HOME_SESSION_SCOPE_ACTIVE, HOME_SESSION_SCOPE_ALL, HOME_SESSION_SCOPE_WORKSPACE } from '../../contracts/src/prefs.ts'
import {
  deletionConflict, PRICES_PATH, ROUTE_PREFIX, SESSION_COMPACT_PATH, SESSION_COST_PATH, SESSION_DELETE_PATH,
  SESSION_PANEL_PATH, SESSION_SEARCH_PATH, SESSION_THRESHOLD_PATH, USAGE_PATH, USERNAME_PATH,
} from '../../contracts/src/routes.ts'
import { readField, type DshRequest, type DshResponse, type DshScope, type HostConfigSource } from '../../engine/node/dsh.ts'
import { harnessPath } from '../../engine/node/harness-home.ts'
import { fenceRefused, methodRefused, readJsonBody, routeFailure, sendJson } from '../../engine/node/http.ts'
import priceSnapshot from '../data/prices.json' with { type: 'json' }
import type { HostWorkspaceRegistry } from './host-services.ts'
import { insideRoot } from './paths.ts'
import { parsePriceDocument } from './prices-document.ts'
import { QUERY_MAX, createSessionSearch } from './search.ts'
import { compactSession } from './session-compact.ts'
import { billingRowsOf, createSessionCost } from './session-cost.ts'
import { SESSION_ID_RE, sessionDirectoryName } from './session-name.ts'
import { createSessionPanel } from './session-panel.ts'
import type { PanelPressure } from './session-panel-context.ts'
import type { ThresholdAction, ThresholdState } from '../../contracts/src/compaction.ts'
import type { UsageService } from './usage.ts'

/** Host-only access to the agent's scoped backend. Never return its raw pressure header. */
export interface SessionPolicy {
  pressure(id: string): Promise<PanelPressure | undefined>
  threshold(id: string, action?: ThresholdAction): Promise<ThresholdState | undefined>
}

function parseAction(value: unknown): ThresholdAction | undefined {
  if (value === 'retry') return value
  if (!value || typeof value !== 'object' || !('percent' in value) || Object.keys(value).length !== 1) return
  const { percent } = value
  if (percent === null || (typeof percent === 'number' && Number.isInteger(percent) && percent >= 20 && percent <= 95)) return { percent }
}

const BILLING_ROWS_MAX = 32
const BILLING_ROW_MAX = 256
const DELETE_BODY_MAX = 4096

function readBillingRows(query: URLSearchParams) {
  const currency = query.get('cur')
  const rows = query.getAll('b').slice(0, BILLING_ROWS_MAX).filter(row => row.length <= BILLING_ROW_MAX)
  return billingRowsOf(rows, currency === 'CNY' || currency === 'USD' ? currency : null)
}

/** Reject symlink escapes without assuming every persistence provider stores directories. */
function withinSessionsRoot(ctx: DshScope, sessionId: string) {
  const root = harnessPath(ctx, 'sessions')
  if (statSync(root, { throwIfNoEntry: false }) === undefined) return true
  const realRoot = realpathSync(root)
  const storedName = sessionDirectoryName(sessionId)
  for (const entry of readdirSync(root)) {
    const candidate = join(root, entry, storedName)
    if (statSync(candidate, { throwIfNoEntry: false })?.isDirectory() && !insideRoot(realpathSync(candidate), realRoot, true)) return false
  }
  return true
}

/** No release callback: a live session, even an idle one, stays with its owner. */
async function deleteArchived(ctx: DshScope, res: DshResponse, value: unknown) {
  const sessionId = (value as { sessionId?: unknown } | null)?.sessionId
  if (typeof sessionId !== 'string' || !SESSION_ID_RE.test(sessionId)) {
    sendJson(res, 400, { ok: false, error: 'invalid session id' })
    return
  }
  const registry = ctx.get('workspaceRegistry') as HostWorkspaceRegistry | undefined
  if (typeof registry?.deleteArchivedSession !== 'function') {
    sendJson(res, 503, { ok: false, error: 'archived session deletion unavailable' })
    return
  }
  if (!withinSessionsRoot(ctx, sessionId)) {
    sendJson(res, 403, { ok: false, error: 'session directory outside the sessions root' })
    return
  }
  try {
    const deleted = await registry.deleteArchivedSession(sessionId)
    sendJson(res, 200, { ok: true, ghost: deleted.length === 0 })
  } catch (error) {
    const code = deletionConflict(error)
    if (code === null) throw error
    sendJson(res, 409, { ok: false, error: 'session deletion refused', code })
  }
}

/** Each registration and subscription belongs to this webServer injection. */
export function registerRoutes(
  scope: DshScope, config: HostConfigSource, usage: UsageService,
  observe?: (listener: () => void) => () => void, policy?: SessionPolicy,
) {
  const server = scope.webServer
  if (!server) return
  scope.effect(() => {
    const prices = parsePriceDocument(priceSnapshot)
    const sessionCost = createSessionCost(scope, prices)
    const sessionPanel = createSessionPanel(scope, policy)
    const sessionSearch = createSessionSearch(scope)
    const disposers = [sessionCost.dispose, sessionPanel.dispose, sessionSearch.dispose]
    let disposed = false
    const report = (label: string, error: unknown) => scope.logger?.warn?.(`${PACKAGE_NAME}: ${label}: ${String(error)}`)
    sessionCost.ensure()
    sessionPanel.ensure()

    const register = (
      path: string,
      methods: string[],
      handle: (req: DshRequest, res: DshResponse, query: URLSearchParams, active: () => boolean) => void | Promise<void>,
    ) => {
      try {
        const dispose = server.register({
          kind: 'exact', path,
          async handler(req, res, peer) {
            if (methodRefused(req, res, methods)) return
            // Recheck after awaits, especially body reads preceding an irreversible operation.
            const active = () => {
              if (disposed) {
                sendJson(res, 503, { ok: false, error: 'presentation inactive' })
                return false
              }
              return !fenceRefused(scope, req, res, peer)
            }
            if (!active()) return
            try {
              await handle(req, res, new URL(req.url ?? '/', 'http://local').searchParams, active)
            } catch (error) {
              routeFailure(res, error)
            }
          },
        })
        disposers.push(dispose)
      } catch (error) {
        // A conflicting optional route must not prevent the other routes from mounting.
        report(`${path} unavailable`, error)
      }
    }

    register(`${ROUTE_PREFIX}/model-descriptions.json`, ['GET', 'HEAD'], (req, res) => {
      sendJson(res, 200, modelDescriptions, req.method)
    })
    register(USERNAME_PATH, ['GET', 'HEAD'], (req, res) => {
      let username = ''
      try {
        username = userInfo().username
      } catch (error) {
        // Containers without a passwd entry can still show the generic greeting.
        report('username unavailable', error)
      }
      sendJson(res, 200, { ok: true, username }, req.method)
    })
    register(PRICES_PATH, ['GET'], (_req, res) => {
      sendJson(res, 200, { ok: true, origin: 'bundled', document: prices })
    })
    function dashboardEnabled() {
      const layout = readField(scope, config, 'homeLayout')
      return readField(scope, config, 'homeStats') !== false
        && (layout === undefined || layout === 'workbench' || layout === HOME_LAYOUT_STUDIO)
    }
    // Volatile updates arrive on the original loader fiber, not the webServer injection.
    const unobserve = observe?.(() => { if (!dashboardEnabled()) usage.releaseDashboard() })
    if (unobserve) disposers.push(unobserve)
    disposers.push(usage.releaseDashboard)
    register(USAGE_PATH, ['GET', 'HEAD'], (req, res, params) => {
      if (!dashboardEnabled()) {
        usage.releaseDashboard()
        sendJson(res, 200, { ok: true, value: null, computing: false }, req.method)
        return
      }
      const requested = params.get('scope')
      const selection = requested === HOME_SESSION_SCOPE_ACTIVE || requested === HOME_SESSION_SCOPE_WORKSPACE
        ? requested : HOME_SESSION_SCOPE_ALL
      const workspaceId = selection === HOME_SESSION_SCOPE_WORKSPACE ? (params.get('workspace') ?? '').trim().slice(0, 128) : ''
      void usage.refresh(selection, workspaceId)
      sendJson(res, 200, usage.snapshot(selection, workspaceId), req.method)
    })
    register(SESSION_SEARCH_PATH, ['GET'], async (_req, res, params, active) => {
      const query = (params.get('q') ?? '').trim().slice(0, QUERY_MAX)
      const answer = query === '' ? await sessionSearch.warm().then(() => ({ sessions: [] })) : await sessionSearch.search(query)
      if (active()) sendJson(res, 200, { ok: true, ...answer })
    })
    register(SESSION_DELETE_PATH, ['POST'], async (req, res, _params, active) => {
      const body = await readJsonBody(req, res, DELETE_BODY_MAX)
      if (body.ok && active()) await deleteArchived(scope, res, body.value)
    })
    function sessionRoute(path: string, method: 'GET' | 'POST', read: (id: string, query: URLSearchParams) => Promise<object>) {
      register(path, [method], async (_req, res, query, active) => {
        const sessionId = (query.get('id') ?? '').trim()
        if (!SESSION_ID_RE.test(sessionId)) {
          sendJson(res, 400, { ok: false, error: 'invalid session id' })
          return
        }
        const answer = await read(sessionId, query)
        if (active()) sendJson(res, 200, answer)
      })
    }
    sessionRoute(SESSION_COST_PATH, 'GET', async (id, query) => ({ ok: true, value: await sessionCost.get(id, readBillingRows(query)) }))
    sessionRoute(SESSION_PANEL_PATH, 'GET', async (id, query) => {
      const [value, state] = await Promise.all([
        sessionPanel.get(id, query.get('live') === '1'),
        policy?.threshold(id).catch(() => undefined),
      ])
      if (!state) return { ok: true, value }
      // The cached fold carries Auto. Overlay the confirmed trigger on this response
      // only, so the rail and popover agree without changing a later Auto reading.
      const context = value.context
      if (!context || state.percent === null) return { ok: true, value: { ...value, policy: state } }
      const current = { ...context }
      if (state.error === 'budget' || state.maxPercent === null || state.percent > state.maxPercent) delete current.compaction
      else current.compaction = { thresholdTokens: Math.ceil(context.window * state.percent / 100) }
      return { ok: true, value: { ...value, context: current, policy: state } }
    })
    register(SESSION_THRESHOLD_PATH, ['POST'], async (req, res, query, active) => {
      const id = query.get('id') ?? ''
      const body = await readJsonBody(req, res, 256)
      if (!body.ok || !active()) return
      const action = parseAction(body.value)
      if (!SESSION_ID_RE.test(id) || action === undefined) {
        sendJson(res, 400, { ok: false, code: 'invalid' })
        return
      }
      const state = await policy?.threshold(id, action).catch(() => undefined)
      if (!active()) return
      if (!state) sendJson(res, 409, { ok: false, code: 'unavailable' })
      else sendJson(res, 200, { ok: true, policy: state })
    })
    sessionRoute(SESSION_COMPACT_PATH, 'POST', id => compactSession(scope, id))

    return () => {
      disposed = true
      for (const dispose of disposers) {
        try { dispose() } catch (error) { report('route disposal failed', error) }
      }
    }
  }, `${PACKAGE_NAME}: host routes`)
}
