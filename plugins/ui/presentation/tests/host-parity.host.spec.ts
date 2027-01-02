import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { join } from 'node:path'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setImmediate as yieldTurn } from 'node:timers/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import { refusalOf } from '../packages/engine/node/http.ts'
import type { DshPeerScope, DshRoute, DshScope } from '../packages/engine/node/dsh.ts'

const owner = { principal: { kind: 'owner' }, signal: new AbortController().signal }

async function mount(config = {}, services: Record<string, unknown> = {}, observe?: (listener: () => void) => () => void) {
  const { apply } = await import('../packages/host/src/index.ts')
  const home = mkdtempSync(join(tmpdir(), 'olumi-host-'))
  const routes = new Map<string, DshRoute>()
  const cleanups: (() => void)[] = []
  const stop = () => { for (const cleanup of cleanups.splice(0).reverse()) cleanup() }
  onTestFinished(() => { stop(); rmSync(home, { recursive: true, force: true }) })
  const ctx: DshScope = {
    skills: services.skills as DshScope['skills'],
    get: name => name === 'dshHomePath' ? (...parts: string[]) => join(home, ...parts) : services[name],
    effect(run) {
      const cleanup: unknown = run()
      if (typeof cleanup === 'function') cleanups.push(() => cleanup())
    },
    inject([name], run) { if (name && (name === 'webServer' || name in services)) run(ctx) },
    webServer: { register(route) {
      if (routes.has(route.path)) throw new Error('duplicate route')
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    } },
  }
  apply(ctx, config, observe)
  async function request(path: string, method = 'GET', body = '', peer: DshPeerScope = owner) {
    const req = new IncomingMessage(new Socket())
    req.url = `/olumi-ui/${path}`
    req.method = method
    req.push(body)
    req.push(null)
    const res = new ServerResponse(req)
    const end = vi.spyOn(res, 'end').mockReturnValue(res)
    const route = routes.get(new URL(req.url, 'http://localhost').pathname)
    if (!route) throw new Error(`missing route ${req.url}`)
    await route.handler(req, res, peer)
    expect(end).toHaveBeenCalledOnce()
    const bytes = end.mock.calls[0]?.[0]
    return { status: res.statusCode, body: bytes ? JSON.parse(String(bytes)) : undefined }
  }
  return { routes, request, stop, home }
}

it('requires a live owner peer even for a loopback request', () => {
  const req = new IncomingMessage(new Socket())
  req.headers.host = 'localhost'
  Object.defineProperty(req.socket, 'remoteAddress', { value: '127.0.0.1' })
  const ctx = { get: () => undefined }
  expect(refusalOf(ctx, req)).toBe(403)
  expect(refusalOf(ctx, req, { principal: { kind: 'owner' } })).toBe(403)
  expect(refusalOf(ctx, req, { ...owner, signal: AbortSignal.abort() })).toBe(403)
  expect(refusalOf(ctx, req, { ...owner, principal: { kind: 'guest' } })).toBe(403)
  expect(refusalOf(ctx, req, owner)).toBeUndefined()
})

it('serves only the approved private routes and bundled documents, then unregisters them', async () => {
  const { routes, request, stop } = await mount()
  expect([...routes.values()].every(route => route.kind === 'exact')).toBe(true)
  expect([...routes.keys()].sort()).toEqual([
    'model-descriptions.json', 'prices', 'session-compact', 'session-cost', 'session-delete',
    'session-panel', 'session-search', 'session-threshold', 'usage', 'username',
  ].map(path => `/olumi-ui/${path}`))
  expect(await request('prices')).toMatchObject({ status: 200, body: { origin: 'bundled', document: { schemaVersion: 1 } } })
  expect((await request('prices', 'POST')).status).toBe(405)
  expect(await request('model-descriptions.json')).toMatchObject({ status: 200, body: { version: 1, fallback: 'en' } })
  expect(await request('model-descriptions.json', 'HEAD')).toEqual({ status: 200, body: undefined })
  stop()
  expect(routes.size).toBe(0)
})

it('reads the live dashboard switch before starting or serving a usage pass', async () => {
  const list = vi.fn(async () => [])
  let enabled = false
  const { request } = await mount({ homeStats: { get: () => enabled } }, { sessionPersistence: { list } })
  expect(await request('usage')).toMatchObject({ body: { value: null, computing: false } })
  expect(list).not.toHaveBeenCalled()
  enabled = true
  expect(await request('usage')).toMatchObject({ body: { computing: true } })
  await vi.waitFor(() => expect(list).toHaveBeenCalledOnce())
  enabled = false
  expect(await request('usage')).toMatchObject({ body: { value: null, computing: false } })
})

async function pendingUsage(services: Record<string, unknown> = {}) {
  const firstRead = Promise.withResolvers<void>()
  const resume = Promise.withResolvers<void>()
  const dispose = vi.fn()
  const observeSession = vi.fn(async () => {
    firstRead.resolve()
    await resume.promise
    return { events: [{ type: 'assistant/message', seq: 0, time: 1000, data: { usage: { inputTokens: 5 } } }], dispose }
  })
  const prefs = { homeStats: true, homeLayout: 'workbench' }
  const listeners = new Set<() => void>()
  const mounted = await mount({ homeStats: { get: () => prefs.homeStats }, homeLayout: { get: () => prefs.homeLayout } }, {
    sessionQuery: { observeSession }, ...services,
  }, (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  })
  for (const id of ['a', 'b']) {
    const dir = join(mounted.home, 'sessions', 'project', id)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'session.jsonl'), '')
  }
  await mounted.request('usage')
  await firstRead.promise
  return {
    ...mounted, observeSession, dispose, resume: resume.resolve,
    update(patch: Partial<typeof prefs>) {
      Object.assign(prefs, patch)
      for (const listener of listeners) listener()
    },
  }
}

it.each([{ homeStats: false }, { homeLayout: 'classic' }, { homeLayout: 'off' }])(
  'releases a pending dashboard read without scanning or saving more history after %j', async (patch) => {
    const run = await pendingUsage()
    run.update(patch)
    run.resume()
    // Let both potential session folds and their final record write reach the event loop.
    await yieldTurn()
    await yieldTurn()
    await yieldTurn()
    expect(run.observeSession).toHaveBeenCalledOnce()
    expect(run.dispose).toHaveBeenCalledOnce()
    expect(existsSync(join(run.home, 'olumi-ui', 'usage.json'))).toBe(false)
    expect(await run.request('usage')).toMatchObject({ body: { value: null, computing: false } })
    run.update({ homeStats: true, homeLayout: 'studio' })
    await vi.waitFor(async () => expect((await run.request('usage')).body.value?.totals.input).toBe(10))
    expect(run.observeSession).toHaveBeenCalledTimes(3)
  },
)

it('can resume immediately without joining or publishing the abandoned generation', async () => {
  const run = await pendingUsage()
  run.update({ homeStats: false })
  run.update({ homeStats: true })
  expect((await run.request('usage')).body.computing).toBe(true)
  await vi.waitFor(() => expect(run.observeSession).toHaveBeenCalledTimes(2))
  run.resume()
  await vi.waitFor(async () => expect((await run.request('usage')).body.value?.totals.input).toBe(10))
  expect(run.observeSession).toHaveBeenCalledTimes(3)
  expect(run.dispose).toHaveBeenCalledTimes(3)
})

it('keeps a shared pass alive for an authorized widget without admitting the disabled dashboard', async () => {
  type Capability = { call(instance: unknown, args: unknown, signal: AbortSignal): Promise<unknown> }
  let widget: Capability
  const unregister = vi.fn()
  const run = await pendingUsage({ widgetBoard: {
    apiVersion: 3,
    registerCapability(capability: Capability) {
      widget = capability
      return unregister
    },
  } })
  const answer = widget!.call({}, {}, new AbortController().signal)
  run.update({ homeStats: false })
  expect(await run.request('usage')).toMatchObject({ body: { value: null, computing: false } })
  run.resume()
  expect(await answer).toMatchObject({ ready: true, totals: { calls: 2, input: 10 } })
  expect(run.observeSession).toHaveBeenCalledTimes(2)
  expect(run.dispose).toHaveBeenCalledTimes(2)
  expect(await run.request('usage')).toMatchObject({ body: { value: null, computing: false } })
  run.stop()
  expect(unregister).toHaveBeenCalledOnce()
})

it('delegates only an admitted owner POST to the single-archive guard, with no alternate deletion', async () => {
  const deleteSession = vi.fn()
  const deleteArchivedSession = vi.fn().mockRejectedValueOnce({ code: 'WORKSPACE_SESSION_DELETE_GUARDED' }).mockResolvedValue([])
  const registry: Record<string, unknown> = { deleteSession, deleteArchivedSession }
  const { request } = await mount({}, { workspaceRegistry: registry })
  const body = JSON.stringify({ sessionId: 'archived' })
  expect((await request('session-delete')).status).toBe(405)
  expect((await request('session-delete', 'POST', '{')).status).toBe(400)
  expect((await request('session-delete', 'POST', '{"sessionId":"../invalid"}')).status).toBe(400)
  const lease = new AbortController()
  const late = request('session-delete', 'POST', body, { ...owner, signal: lease.signal })
  lease.abort()
  expect((await late).status).toBe(403)
  expect(deleteArchivedSession).not.toHaveBeenCalled()
  expect(await request('session-delete', 'POST', body)).toMatchObject({ status: 409, body: { code: 'WORKSPACE_SESSION_DELETE_GUARDED' } })
  expect(await request('session-delete', 'POST', body)).toMatchObject({ status: 200, body: { ghost: true } })
  expect(deleteArchivedSession.mock.calls).toEqual([['archived'], ['archived']])
  delete registry.deleteArchivedSession
  expect((await request('session-delete', 'POST', body)).status).toBe(503)
  expect(deleteSession).not.toHaveBeenCalled()
})

it('runs only the host compact command on an existing agent', async () => {
  const agent = { id: 'live' }
  const execute = vi.fn(async () => ({ result: { kind: 'success', text: 'done' } }))
  const { request } = await mount({}, { agents: { get: (id: string) => id === 'live' ? agent : undefined }, commands: { execute } })
  expect((await request('session-compact?id=live')).status).toBe(405)
  expect((await request('session-compact?id=live', 'POST', '', {})).status).toBe(403)
  expect((await request('session-compact?id=gone', 'POST')).body).toEqual({ ok: false, code: 'no-agent' })
  expect((await request('session-compact?id=live', 'POST')).body).toEqual({ ok: true, text: 'done' })
  expect(execute).toHaveBeenCalledExactlyOnceWith(agent, '/compact', [], expect.any(AbortSignal))
})

it('uses the same settled events for persistent usage, custom prices, search and panel leases', async () => {
  const dispose = vi.fn()
  const events = [{
    type: 'assistant/message', seq: 0, time: Date.UTC(2026, 10, 15),
    data: { usage: { inputTokens: 10, outputTokens: 2 }, message: { source: { model: 'custom' }, content: [{ type: 'text', text: '你好 工作台' }] } },
  }]
  const observeSession = vi.fn(async () => ({ events, header: { cwd: tmpdir() }, dispose }))
  const { home, request } = await mount({}, {
    sessionPersistence: { list: async () => [{ header: { id: 's' }, revision: 1 }] },
    sessions: { list: () => [] }, sessionQuery: { observeSession },
  })
  const dir = join(home, 'sessions', 'project', 's')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'session.jsonl'), '')
  expect((await request('usage')).body.computing).toBe(true)
  await vi.waitFor(async () => expect((await request('usage')).body.value?.totals).toMatchObject({ calls: 1, input: 10, output: 2 }))
  expect(existsSync(join(home, 'olumi-ui', 'usage.json'))).toBe(true)
  expect((await request('session-cost?id=s&cur=CNY&b=custom|2|1|5')).body.value).toMatchObject({ cny: 30, model: 'custom' })
  expect((await request('session-search?q=工作台')).body.sessions).toMatchObject([{ sessionId: 's', role: 'assistant' }])
  expect((await request('session-panel?id=s')).body.value.directory).toBe(tmpdir())
  expect(observeSession).toHaveBeenCalledTimes(4)
  expect(dispose).toHaveBeenCalledTimes(4)
})

it('exposes the packaged diagram skill only while enabled and mounted', async () => {
  const control = new AbortController()
  type Factory = Parameters<NonNullable<NonNullable<DshScope['skills']>['registerProvider']>>[0]
  let provider: ReturnType<Factory>
  let enabled = true
  let changed: (() => void) | undefined
  const invalidate = vi.fn()
  const skills = { registerProvider(create: Factory) {
    provider = create({ signal: control.signal, invalidate })
    return () => control.abort()
  } }
  const { stop } = await mount({ chatDiagrams: { get: () => enabled } }, { skills }, (listener) => {
    changed = listener
    return () => { changed = undefined }
  })
  const [skill] = await provider!.list()
  expect(skill).toMatchObject({ name: 'olumi-diagram', provider: 'olumi-ui', rank: 600 })
  expect((await provider!.get(skill, {}))?.content).toContain('Mermaid')
  enabled = false
  changed?.()
  changed?.()
  expect(invalidate).toHaveBeenCalledOnce()
  expect(await provider!.list()).toEqual([])
  expect(await provider!.get(skill, {})).toBeUndefined()
  enabled = true
  const late = provider!.get(skill, {})
  control.abort()
  expect(await late).toBeUndefined()
  stop()
  expect(changed).toBeUndefined()
})
