import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createSessionPanel } from '../plugins/ui/presentation/packages/host/src/session-panel.ts'

const route = { provider: 'alpha', model: 'same-name' }
const text = value => ({ type: 'text', text: value })
const tool = (name, description, options = {}) => ({ name, description, parameters: { type: 'object' }, ...options })

function recording(tools = []) {
  const events = []
  const append = (type, data, surfaceOp) => events.push({ seq: events.length, type, data, surfaceOp }) - 1
  const message = (role, content, source, surfaceOp = 'append') => {
    const value = { role, source, content }
    if (role === 'user') return append('user/message', value, surfaceOp)
    if (role === 'tool') return append('tool/result', { message: value }, surfaceOp)
    if (role === 'assistant') return append('assistant/message', { message: value, usage: { inputTokens: 300, outputTokens: 80 } }, surfaceOp)
    return append(`${role}/message`, { message: value }, surfaceOp)
  }
  append('request/header', { reason: 'initial', header: { config: route, tools } })
  append('request/context', { ...route, contextWindow: 1000 })
  return { events, append, message }
}

function panelFor(t, log, services = {}) {
  const projections = { contextPressure: { projectedTokens: 380, contextWindow: 1000 }, modelSelection: { next: route } }
  const listeners = new Set()
  const sessionQuery = { async observeSession(id, options) {
    assert.equal(id, 'fixture')
    assert.equal(options.projectionMode, 'all')
    return {
      source: services.agents ? 'live' : 'prepared', events: [...log.events], cursor: log.events.length - 1,
      projections: { values: structuredClone(projections) }, header: { cwd: '/repo' },
    }
  } }
  const panel = createSessionPanel({
    get: name => name === 'sessionQuery' ? sessionQuery : services[name],
    on(name, fn) {
      assert.equal(name, 'session/event')
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }, services.sessionPolicy)
  panel.ensure()
  t.after(() => { panel.dispose(); assert.equal(listeners.size, 0) })
  return {
    projections,
    notify() { for (const listener of listeners) listener({ id: 'fixture' }, log.events.at(-1)) },
    async read(fresh) { return (await panel.get('fixture', fresh)).context },
  }
}

const amount = (context, kind) => context.parts.find(part => part.kind === kind)?.tokens
const sum = parts => parts.reduce((total, part) => total + part.tokens, 0)

test('F1: only retained messages divide occupied tokens, without counting framing as reasoning', async t => {
  const log = recording()
  log.message('user', [text('Hello')], { kind: 'user' })
  log.message('assistant', [text('Hi')], { kind: 'model', ...route })
  const panel = panelFor(t, log)
  const context = await panel.read()
  assert.equal(amount(context, 'conversation'), 380)
  assert.equal(amount(context, 'reasoning'), 0)
  assert.equal(sum(context.parts) / context.window, 0.38)
  assert.equal(context.estimated, true)
  assert.equal(context.provider, route.provider)
  assert.equal(context.model, route.model)
})

test('F1: a prepared log never pairs a previous route sample with a new window or a pending selection', async t => {
  const log = recording()
  log.message('assistant', [text('old')], { kind: 'model', ...route })
  const panel = panelFor(t, log)
  const next = { ...route, provider: 'beta' }
  log.append('model/selection', next)
  panel.projections.modelSelection.next = next
  assert.equal(await panel.read(), null)
  log.append('request/header', { reason: 'change', header: { config: next } })
  log.append('request/context', { ...next, contextWindow: 2000 })
  panel.projections.contextPressure.contextWindow = 2000
  panel.notify()
  assert.equal(await panel.read(), null)
  log.message('assistant', [text('new')], { kind: 'model', ...next })
  panel.notify()
  assert.equal((await panel.read()).window, 2000)
  for (const missing of [{}, { projectedTokens: -1 }, { projectedTokens: NaN }, { contextWindow: 0 }]) {
    panel.projections.contextPressure = missing
    assert.equal(await panel.read(true), null)
  }
})

test('F1: list only loaded skills, combine repeated loads and never expose private bodies or catalog-only entries', async t => {
  const log = recording()
  log.message('user', [text('private catalog')], { kind: 'skill-catalog', form: 'catalog', entries: [
    { name: 'design', description: 'Review layouts' },
    { name: 'unused', description: 'not loaded' },
    { name: 'sensitive', description: 'Use Bearer abc-123' },
  ] })
  log.message('user', [text('private instructions')], { kind: 'skill-invocation', name: 'design', form: 'instructions' })
  log.message('assistant', [text('answer')], { ...route, kind: 'model' })
  const call = (name, callId, toolName = 'skill') => {
    log.append('tool/call', { name: toolName, callId, arguments: JSON.stringify({ name }) })
    log.message('tool', [text(`<skill_content name="${name}">private body</skill_content>`)], { kind: 'tool', callId })
  }
  call('design', 'first')
  call('sensitive', 'second')
  call('spoof', 'third', 'read')
  const panel = panelFor(t, log)
  const context = await panel.read()
  assert.deepEqual(context.details?.skills?.map(({ name, description }) => [name, description]), [
    ['design', 'Review layouts'], ['sensitive', undefined],
  ])
  assert.ok(amount(context, 'tool-result') > 0)
  assert.ok(Math.abs(sum(context.details.skills) - amount(context, 'skills')) < 1e-9)
  assert.doesNotMatch(JSON.stringify(context), /private|unused|Bearer|abc-123|spoof/)
})

test('F1: memory shares follow represented sections, never disclose hidden or out-of-project paths', async t => {
  const log = recording()
  const paths = ['AGENTS.md', 'docs/CLAUDE.md', '../private/AGENTS.md', '/private/keys.md', '.hidden/AGENTS.md', 'C:\\outside\\AGENTS.md', 'dir/../../outside.md', 'secret.md']
  const changes = paths.map(path => ({ path, action: 'set', scope: 'private-scope', digest: 'private-digest' }))
  const content = paths.map((path, index) => `Instructions from: ${path}\n\n${'private'.repeat(index + 1)}`).join('\n\n')
  log.message('user', [text(content)], { kind: 'agent-instructions', form: 'instructions', baseline: true, changes })
  log.message('assistant', [text('answer')], { ...route, kind: 'model' })
  const panel = panelFor(t, log)
  const context = await panel.read()
  assert.deepEqual(context.details.memory?.map(item => item.name), ['AGENTS.md', 'docs/CLAUDE.md'])
  const [first, second] = context.details.memory
  assert.equal(first.kind, 'injection')
  assert.ok(first.tokens > 0 && first.tokens < second.tokens)
  assert.ok(sum(context.details.memory) < amount(context, 'injection'))
  assert.doesNotMatch(JSON.stringify(context), /private|hidden|outside|secret/)
  log.message('user', [text('Instructions removed: AGENTS.md')], {
    kind: 'agent-instructions', changes: [{ action: 'remove', path: 'AGENTS.md', scope: '.' }],
  })
  panel.notify()
  assert.deepEqual((await panel.read()).details.memory.map(item => item.name), ['docs/CLAUDE.md'])
})

function livePanel(t, log, tools = []) {
  const state = { current: {
    ...route, window: 1000, header: { config: route, tools }, deferred: [],
    measurement: { logRevision: log.events.length, totalTokens: 0, nodes: [] },
  } }
  const panel = panelFor(t, log, {
    agents: { get: () => ({ session: { seq: log.events.length } }) },
    sessionPolicy: { async pressure(id) {
      assert.equal(id, 'fixture')
      if (state.current instanceof Error) throw state.current
      return state.current
    } },
  })
  return { ...panel, state }
}

test('F1: live pressure follows the gate on model switch, tool completion and compaction before new usage', async t => {
  const log = recording()
  const first = log.message('user', [text('first')], { kind: 'user' })
  const agent = log.message('assistant', [{ type: 'tool-call', name: 'read', arguments: '{}', callId: 'r1' }], { ...route, kind: 'model' })
  log.append('tool/call', { name: 'read', callId: 'r1', arguments: '{}' })
  const { state, read, notify, projections } = livePanel(t, log)
  const nodes = [{ seq: first, tokens: 200 }, { seq: agent, tokens: 100 }]
  state.current.measurement = { logRevision: log.events.length, totalTokens: 300, nodes }
  assert.equal((await read()).used, 300)
  const next = { ...route, provider: 'beta' }
  log.append('model/selection', next)
  projections.modelSelection.next = next
  state.current = { ...next, window: 500, header: { config: next }, deferred: [],
    measurement: { logRevision: log.events.length, totalTokens: 300, nodes } }
  notify()
  const changed = await read()
  assert.equal(changed.used / changed.window, 0.6)
  assert.equal(changed.provider, 'beta')
  const result = log.message('tool', [text('file')], { kind: 'tool', callId: 'r1' })
  state.current.measurement = { logRevision: log.events.length, totalTokens: 390, nodes: [...nodes, { seq: result, tokens: 90 }] }
  notify()
  const completed = await read()
  assert.equal(amount(completed, 'tool-result'), 90)
  assert.equal(completed.used, 390)
  const summary = log.message('user', [text('recap')], { kind: 'compaction' }, { op: 'replace', startSeq: first, endSeq: result })
  state.current.measurement = { logRevision: log.events.length, totalTokens: 10, nodes: [{ seq: summary, tokens: 10 }] }
  notify()
  const compacted = await read()
  assert.equal(compacted.used, 10)
  assert.equal(amount(compacted, 'tool-result'), 0)
  assert.equal(amount(compacted, 'tool-call'), 0)
})

test('F1: a single routed reading covers all nine categories and separates deferred and activated MCP metadata', async t => {
  const active = tool('mcp__files__query', 'Search files')
  const later = tool('mcp__docs__query', 'Find documents', { deferLoading: true, parameters: { private: 'not a description' } })
  const tools = [tool('read', 'Read'), active, active, later, tool('mcp__other__get', 'Read /private/key using api_key=abc')]
  const log = recording(tools)
  const system = log.message('system', [text('private prompt')], { kind: 'system-prompt' })
  const user = log.message('user', [text('hi'), { type: 'image', attachment: { width: 400, height: 400 } }], { kind: 'user' })
  const memory = log.message('user', [text('Instructions from: AGENTS.md\n\nprivate body')], {
    kind: 'agent-instructions', changes: [{ path: 'AGENTS.md', action: 'set' }],
  })
  const skill = log.message('user', [text('private skill')], { kind: 'skill-invocation', name: 'docs' })
  const assistant = log.message('assistant', [{ type: 'reasoning', text: 'private reasoning' }, { type: 'tool-call', name: 'read', arguments: '{}' }], { kind: 'model', ...route })
  const result = log.message('tool', [text('private result')], { kind: 'tool', callId: 'r' })
  const { read, state, notify } = livePanel(t, log, tools)
  state.current.deferred = [later.name]
  state.current.measurement = {
    logRevision: log.events.length, totalTokens: 380,
    nodes: [system, user, memory, skill, assistant, result].map(seq => ({ seq, tokens: 30 })),
  }
  const context = await read()
  for (const category of ['system', 'conversation', 'attachment', 'injection', 'skills', 'reasoning', 'tool-call', 'tool-result', 'tools', 'mcp']) {
    assert.ok(amount(context, category) > 0, category)
  }
  assert.ok(Math.abs(sum(context.parts) - 380) < 1e-9)
  assert.deepEqual(context.details.deferred, [{ name: 'query', source: 'docs', description: 'Find documents', kind: 'mcp' }])
  assert.deepEqual(context.details.mcp.map(({ name, source, description }) => [name, source, description]), [
    ['query', 'files', 'Search files'], ['get', 'other', undefined],
  ])
  assert.ok(Math.abs(sum(context.details.mcp) - amount(context, 'mcp')) < 1e-9)
  assert.doesNotMatch(JSON.stringify(context), /private|parameters|api_key|not a description/)
  state.current.header.tools = [tools[0], active, tools[4]]
  state.current.deferred = []
  assert.deepEqual((await read(true)).parts, context.parts)
  state.current.header.tools = tools
  notify()
  const activated = await read()
  assert.equal(activated.details.mcp.length, 3)
  assert.deepEqual(activated.details.deferred, [])
  assert.ok(amount(activated, 'mcp') > amount(context, 'mcp'))
})

test('F1: a missing, failed, or mismatched live meter never reuses a stale projected value', async t => {
  const log = recording()
  const seq = log.message('assistant', [text('old')], { kind: 'model', ...route })
  const { read, state } = livePanel(t, log)
  const snapshot = { ...state.current, measurement: { logRevision: log.events.length, totalTokens: 42, nodes: [{ seq, tokens: 42 }] } }
  for (const bad of [
    undefined, new Error('private meter diagnostics'), { ...snapshot, window: NaN },
    { ...snapshot, measurement: { ...snapshot.measurement, logRevision: log.events.length + 1 } },
    { ...snapshot, header: { config: { ...route, provider: 'beta' } } },
  ]) {
    state.current = bad
    assert.equal(await read(true), null)
  }
  state.current = snapshot
  assert.equal((await read()).used, 42)
})

test('F1: session events invalidate an in-flight measurement and a concurrent refresh reads the new route', async t => {
  const log = recording()
  const seq = log.message('assistant', [text('old')], { kind: 'model', ...route })
  const { read, notify, projections, state } = livePanel(t, log)
  const waiting = Promise.withResolvers()
  const started = Promise.withResolvers()
  const previous = { ...state.current, measurement: { logRevision: log.events.length, totalTokens: 42, nodes: [{ seq, tokens: 42 }] } }
  state.current = { then(resolve) { started.resolve(); waiting.promise.then(resolve) } }
  const first = read()
  await started.promise
  const next = { ...route, provider: 'beta' }
  log.append('model/selection', next)
  projections.modelSelection.next = next
  state.current = { ...previous, ...next, header: { config: next }, window: 500,
    measurement: { ...previous.measurement, logRevision: log.events.length } }
  notify()
  const second = read(true)
  waiting.resolve(previous)
  assert.equal(await first, null)
  assert.equal((await second).provider, 'beta')
})

test('F1: repeated replacements retire the positional range even when its first sequence is newer than its last', async t => {
  const log = recording()
  const first = log.message('user', [text('start')], { kind: 'user' })
  const skill = log.message('user', [text('old')], { kind: 'skill-invocation', name: 'retired' })
  log.message('assistant', [text('tail')], { kind: 'model', ...route })
  const checkpoint = log.message('user', [text('checkpoint')], { kind: 'compaction' }, { op: 'replace', startSeq: first, endSeq: first })
  const panel = panelFor(t, log)
  assert.equal((await panel.read()).details.skills.length, 1)
  log.message('user', [text('recap')], { kind: 'compaction' }, { op: 'replace', startSeq: checkpoint, endSeq: skill })
  panel.notify()
  const context = await panel.read()
  assert.deepEqual(context.details.skills, [])
  assert.equal(amount(context, 'skills'), 0)
})

test('F1: image-only and tool-only messages do not invent conversation text or reasoning', async t => {
  const log = recording()
  const user = log.message('user', [{ type: 'image', attachment: { width: 400, height: 400 } }], { kind: 'user' })
  const call = log.message('assistant', [{ type: 'tool-call', name: 'read', arguments: '{}' }], { ...route, kind: 'model' })
  const { state, read } = livePanel(t, log)
  state.current.measurement = { logRevision: log.events.length, totalTokens: 240, nodes: [{ seq: user, tokens: 200 }, { seq: call, tokens: 40 }] }
  const context = await read()
  assert.equal(amount(context, 'conversation'), 0)
  assert.equal(amount(context, 'reasoning'), 0)
  assert.equal(amount(context, 'attachment'), 200)
  assert.equal(amount(context, 'tool-call'), 40)
})

test('F1: only images still carried by the current request contribute to attachments', async t => {
  const log = recording()
  const image = { type: 'image', attachment: { width: 100, height: 100 } }
  const user = log.message('user', [image, image, text('retained')], { kind: 'user' })
  const { state, read, notify } = livePanel(t, log)
  const measure = async tokens => {
    state.current.measurement = { logRevision: log.events.length, totalTokens: tokens, nodes: [{ seq: user, tokens }] }
    notify()
    return read()
  }
  const original = await measure(220)
  log.append('image/offload', { targets: [{ seq: user, imageIndexes: [0] }] })
  const partial = await measure(140)
  assert.ok(amount(partial, 'attachment') > 0)
  assert.ok(amount(partial, 'attachment') / 140 < amount(original, 'attachment') / 220)
  log.append('image/offload', { targets: [{ seq: user, imageIndexes: [1] }] })
  const omitted = await measure(60)
  assert.equal(amount(omitted, 'attachment'), 0)
})

test('F1: switching to a text-only route prices historical user and tool images as text without mutating the log', async t => {
  const log = recording()
  const image = { type: 'image', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, width: 400, height: 300 } }
  const user = log.message('user', [image], { kind: 'user' })
  const tool = log.message('tool', [text('before'), image, text('after')], { kind: 'tool', callId: 'r' })
  const { read, state, projections, notify } = livePanel(t, log)
  const select = async (selection, projectsImagesToText) => {
    log.append('model/selection', selection)
    projections.modelSelection.next = selection
    state.current = {
      ...state.current, ...selection, header: { config: selection }, projectsImagesToText,
      measurement: { logRevision: log.events.length, totalTokens: 60, nodes: [{ seq: user, tokens: 25 }, { seq: tool, tokens: 35 }] },
    }
    notify()
    return read()
  }
  const original = await select(route, false)
  assert.ok(amount(original, 'attachment') > 25)
  const projected = await select({ ...route, provider: 'text' }, true)
  assert.equal(amount(projected, 'attachment'), 0)
  assert.equal(amount(projected, 'conversation'), 25)
  assert.equal(amount(projected, 'tool-result'), 35)
  assert.equal(sum(projected.parts), 60)
  assert.doesNotMatch(JSON.stringify(projected), /sha256|aaaaaaaa|before|after/)
  assert.deepEqual((await select(route, false)).parts, original.parts)
})

test('F1: text-only projection retains the file share beside the image placeholder', async t => {
  const file = { type: 'file', attachment: { name: 'private-file.txt', bytes: 120, attachmentId: `sha256:${'b'.repeat(64)}` } }
  const image = { type: 'image', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, width: 640, height: 480 } }
  const readWith = async block => {
    const log = recording()
    const seq = log.message('user', [file, block], { kind: 'user' })
    const { state, read } = livePanel(t, log)
    state.current.projectsImagesToText = true
    state.current.measurement = { logRevision: log.events.length, totalTokens: 100, nodes: [{ seq, tokens: 100 }] }
    return read()
  }
  const projected = await readWith(image)
  const transmitted = await readWith(text('[image omitted because this model accepts text only; attachment sha256:aaaaaaaa]'))
  assert.deepEqual(projected.parts, transmitted.parts)
  assert.ok(amount(projected, 'attachment') > 0 && amount(projected, 'attachment') < 100)
  assert.doesNotMatch(JSON.stringify(projected), /private-file|sha256|aaaaaaaa/)
})

test('F1: a measured empty context is different from missing attribution', async t => {
  const log = recording()
  const { read, state } = livePanel(t, log)
  const empty = await read()
  assert.equal(empty.used, 0)
  assert.equal(amount(empty, 'conversation'), 0)
  assert.deepEqual(empty.details.memory, [])
  state.current.measurement = { logRevision: log.events.length, totalTokens: 400, nodes: [] }
  const unknown = await read(true)
  assert.equal(unknown.used, 400)
  assert.deepEqual(unknown.parts, [])
  assert.equal(unknown.details, undefined)
})

test('F1: public task names survive credential filtering, but keys and sensitive descriptions do not', async t => {
  const tools = [
    tool('mcp__work__task_list', 'List tasks'),
    tool('mcp__work__ask-user', 'Set password private-value'),
    tool('mcp__work__sk-test-key', 'Hidden'),
    tool('mcp__work__post', 'Use ghp_example'),
  ]
  const { read, state } = livePanel(t, recording(tools), tools)
  state.current.measurement.totalTokens = 50
  const context = await read()
  assert.deepEqual(context.details.mcp.map(item => item.name), ['task_list', 'ask-user', 'post'])
  assert.doesNotMatch(JSON.stringify(context), /password|private-value|sk-test-key|Hidden|ghp_example/)
})

for (const size of [0, 12, 13, 100]) {
  test(`F2: each detail group has exactly ${size} public entries, including the final item`, async t => {
    const ids = Array.from({ length: size }, (_, i) => `item-${i + 1}`)
    const tools = ids.flatMap(id => [tool(`mcp__now__${id}`, 'Read'), tool(`mcp__later__${id}`, 'Write', { deferLoading: true })])
    const log = recording(tools)
    const nodes = []
    for (const name of ids) {
      nodes.push({ seq: log.message('user', [text('example')], { kind: 'skill-invocation', name }), tokens: 20 })
      const path = `${name}/AGENTS.md`
      nodes.push({ seq: log.message('user', [text(`Instructions from: ${path}\n\nexample`)], {
        kind: 'agent-instructions', changes: [{ path, action: 'set' }],
      }), tokens: 20 })
    }
    const { read, state } = livePanel(t, log, tools)
    state.current.deferred = tools.filter(row => row.deferLoading).map(row => row.name)
    state.current.measurement = { logRevision: log.events.length, totalTokens: size * 80, nodes }
    const { details } = await read()
    for (const group of ['mcp', 'skills', 'deferred']) assert.deepEqual(details[group].map(row => row.name), ids)
    assert.deepEqual(details.memory.map(row => row.name), ids.map(name => `${name}/AGENTS.md`))
  })
}
