/** Private route names registered by the host and addressed by the browser (D73). */
import { PACKAGE_NAME } from './package.ts'

/** The origin root the host registers this plugin's routes under. */
export const ROUTE_ROOT = `/${PACKAGE_NAME}`

/**
 * The document's own directory, which the served page resolves URLs against. The
 * host serves origin-root routes and never learns the mount (`dsh --public-url`
 * advertises only); behind a prefix-stripping proxy the same routes answer under
 * the mount, and the directory stays at the mount root across in-page navigation.
 * @param documentBase - the document's base URL.
 */
export function deployRootOf(documentBase: string): string {
  return new URL('.', documentBase).href
}

/** The document's base URL when this module runs in a browser; absent in Node. */
const DOCUMENT_BASE = (globalThis as unknown as { document?: { baseURI?: string } }).document?.baseURI

/** The browser's deployment root; null in Node, where the host half keeps the origin root. */
export const DEPLOY_ROOT = typeof DOCUMENT_BASE === 'string' ? deployRootOf(DOCUMENT_BASE) : null

/**
 * The route prefix under a deployment root: the origin root with no root (Node),
 * the mounted path otherwise. Pure so the contract spec judges both entries.
 * @param deployRoot - the document's directory, or null for the host's origin root.
 */
export function routePrefixUnder(deployRoot: string | null): string {
  return deployRoot === null ? ROUTE_ROOT : new URL(ROUTE_ROOT.slice(1), deployRoot).pathname
}

/** Route prefix this plugin owns: the origin root in Node, the mounted path in the browser. */
export const ROUTE_PREFIX = routePrefixUnder(DEPLOY_ROOT)

/**
 * Resolve a build-baked origin-root address against a deployment root. The build
 * bakes `${ROUTE_ROOT}/assets/…`; the leading slash is dropped so the address
 * resolves against the document's directory rather than the origin root.
 * @param baked - the origin-root address the build wrote.
 * @param deployRoot - the document's directory, or null to keep the baked address.
 */
export function assetUrlUnder(baked: string, deployRoot: string | null): string {
  return deployRoot === null ? baked : new URL(baked.replace(/^\/+/, ''), deployRoot).href
}

/** One-shot host OS user route; the browser half caches the response and never polls. */
export const USERNAME_PATH = `${ROUTE_PREFIX}/username`

/** Deletes stored session data and its archive id; the browser has no host deletion API. */
export const SESSION_DELETE_PATH = `${ROUTE_PREFIX}/session-delete`

/** Expected refusals retain the archive row (HTTP 409); other failures propagate (D75). */
export function deletionConflict(error: unknown): string | null {
  const failure = error as { code?: string; name?: string; cause?: unknown } | null
  if (failure?.cause !== undefined) return null
  if (failure?.code === 'WORKSPACE_ARCHIVED_SESSION_DELETE_REFUSED' || failure?.code === 'WORKSPACE_SESSION_DELETE_GUARDED') return failure.code
  if (failure?.name === 'SessionAlreadyOwnedError' || failure?.name === 'WorkspaceSessionDeleteOriginError'
    || failure?.name === 'WorkspaceSessionReleaseTimeoutError') return failure.name
  return null
}

/** Only the legacy route diagnoses an open handle held by this application (D75). */
export function deletionNotice(code: string | undefined, message: string) {
  if (code === 'WORKSPACE_SESSION_DELETE_GUARDED') return 'archiveDeleteProtected'
  if (code === 'WORKSPACE_ARCHIVED_SESSION_DELETE_REFUSED' || code === 'WorkspaceSessionDeleteOriginError') return 'archiveDeleteConditions'
  if (code === 'SessionAlreadyOwnedError' || code === 'WorkspaceSessionReleaseTimeoutError') return 'archiveDeleteBusy'
  return code === undefined && message === 'session is open' ? 'archiveDeleteOpen' : 'archiveDeleteFailed'
}

/** Host-assembled usage roll-up; browser code cannot reach `sessionQuery` or the cost ledger. */
export const USAGE_PATH = `${ROUTE_PREFIX}/usage`

/** `?q=` searches message content; without it, the route only refreshes its cache. */
export const SESSION_SEARCH_PATH = `${ROUTE_PREFIX}/session-search`

/** The bundled price snapshot, without any third-party update request. */
export const PRICES_PATH = `${ROUTE_PREFIX}/prices`

/** `?id=` selects the session; the host prices its settlements without another plugin. */
export const SESSION_COST_PATH = `${ROUTE_PREFIX}/session-cost`

/** `?id=` selects the session; the answer is the session panel sections' folded data (D113). */
export const SESSION_PANEL_PATH = `${ROUTE_PREFIX}/session-panel`

/** Change or retry a live session's compaction policy. */
export const SESSION_THRESHOLD_PATH = `${ROUTE_PREFIX}/session-threshold`

/** `POST` with a session id compacts that session's own history through the host's compaction seam (D100). */
export const SESSION_COMPACT_PATH = `${ROUTE_PREFIX}/session-compact`
