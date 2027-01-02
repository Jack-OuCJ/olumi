import assert from 'node:assert/strict'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import test from 'node:test'
import { apply } from '../plugins/ui/presentation/packages/host/src/index.ts'

test('only a current owner may change a single session policy; invalid inputs never reach the agent', async t => {
  const calls = []
  const routes = new Map()
  const scope = {
    get: () => undefined,
    inject([service], start) { if (service === 'webServer') start(scope) },
    effect(run) { const stop = run(); if (stop) t.after(stop) },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
  }
  apply(scope, {}, undefined, {
    async threshold(id, action) {
      calls.push([id, action])
      return { status: 'idle', percent: action?.percent ?? null, error: null }
    },
  })
  const route = routes.get('/olumi-ui/session-threshold')
  assert.ok(route, 'session policy route is registered')
  async function request(action, kind = 'owner', id = 'active', revoke = false) {
    const req = new IncomingMessage(new Socket())
    req.url = `${route.path}?id=${id}`
    req.method = 'POST'
    req.push(JSON.stringify(action)); req.push(null)
    const res = new ServerResponse(req)
    let answer
    res.end = body => { answer = JSON.parse(String(body)); return res }
    const controller = new AbortController()
    const done = route.handler(req, res, { principal: { kind }, signal: controller.signal })
    if (revoke) controller.abort()
    await done
    return { status: res.statusCode, answer }
  }
  assert.equal((await request({percent: 60}, 'guest')).status, 403)
  assert.equal((await request({percent: 60}, 'owner', 'active', true)).status, 403)
  assert.equal((await request({percent: 60}, 'owner', '../other')).status, 400)
  for (const percent of [19, 96, 75.5, '70', '', undefined]) assert.equal((await request({percent})).status, 400)
  assert.deepEqual(calls, [])
  for (const percent of [20, 95, null]) assert.equal((await request({percent})).answer.policy.percent, percent)
  assert.equal((await request('retry')).status, 200)
  assert.deepEqual(calls, [['active',{percent:20}],['active',{percent:95}],['active',{percent:null}],['active','retry']])
})

test('the rail and meter use one confirmed threshold, including when the cached reading returns to Auto', async t => {
  const config = { provider: 'fixture', model: 'test' }
  const events = [{ seq: 0, type: 'request/header', data: { header: { config } } }]
  const sessionQuery = { async observeSession() { return { source: 'live', events, header: { cwd: '/repo' } } } }
  const routes = new Map()
  const scope = {
    get: key => key === 'sessionQuery' ? sessionQuery : undefined,
    inject([service], start) { if (service === 'webServer') start(scope) },
    effect(run) { const stop = run(); if (stop) t.after(stop) },
    webServer: { register(route) { routes.set(route.path, route); return () => routes.delete(route.path) } },
  }
  let percent = null
  apply(scope, {}, undefined, {
    async threshold() {
      return { percent, status: 'idle', maxPercent: 67, error: percent > 67 ? 'budget' : null }
    },
    async pressure() {
      return { ...config, window: 100000, header: { config }, deferred: [],
        measurement: { logRevision: 1, totalTokens: 45000, nodes: [] } }
    },
  })
  const route = routes.get('/olumi-ui/session-panel')
  async function read(value) {
    percent = value
    const req = new IncomingMessage(new Socket())
    req.url = `${route.path}?id=active`
    req.method = 'GET'
    const res = new ServerResponse(req)
    let answer
    res.end = body => { answer = JSON.parse(String(body)); return res }
    await route.handler(req, res, { principal: { kind: 'owner' }, signal: new AbortController().signal })
    assert.equal(answer.value.policy.percent, value)
    assert.equal(answer.value.context.used, 45000)
    return answer.value.context.compaction?.thresholdTokens
  }
  const automatic = await read(null)
  assert.equal(await read(50), 50000)
  assert.equal(await read(80), undefined)
  assert.equal(await read(null), automatic)
})
