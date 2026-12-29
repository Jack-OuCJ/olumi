// With engine dependencies installed: (cd .olumi/engine && node --import tsx/esm ../../tests/search-presets.mjs)
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { compare } from './search-comparison.mjs'
import { regress } from './search-boundaries.mjs'
import { failures } from './search-failures.mjs'
import { exercise } from './search-intelligence.mjs'

const engine = fileURLToPath(new URL('../.olumi/engine/', import.meta.url))
const installAnchor = join(engine, 'apps/cli/package.json')
const hasSearch = new Set(['standard', 'cordis', 'ptc'])
const presets = [...hasSearch, 'minimal', 'chat']
const both = ['ignored.ts', 'visible.ts']
const filtered = ['visible.ts']
const codeNames = ['ast_grep', 'code_diagnostics', 'code_outline', 'code_references', 'code_symbol']
const intelligence = names => names.filter(name => codeNames.includes(name)).sort()
const searchNames = names => names.filter(name => name === 'glob' || name === 'grep').sort()

test('shipped search presets', async t => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'olumi-presets-')))
  const workspace = join(home, 'workspace')
  const cwd = process.cwd()
  const env = { HOME: home, DSH_HOME: home, DSH_AGENTS_HOME: join(home, '.agents'), DSH_PRIMARY_RUNTIME: '', BASH_ENV: '' }
  const previous = Object.keys(env).map(key => [key, process.env[key]])
  t.after(async () => {
    process.chdir(cwd)
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true })
  })
  await mkdir(workspace)
  await writeFile(join(workspace, '.dshignore'), 'ignored.ts\n')
  await writeFile(join(workspace, 'ignored.ts'), 'needle\n')
  await writeFile(join(workspace, 'visible.ts'), 'needle\n')
  Object.assign(process.env, env)
  process.chdir(workspace)
  // Product-side white-box fixture: Desktop's reserved profile initializer is not a public export.
  // Use the pinned application's bootstrap instead of reproducing its private bundle list.
  const { createPluginProfile } = await import('../.olumi/engine/apps/desktop/src/project-manager.ts')
  const desktop = join(home, 'profiles/desktop')
  createPluginProfile(desktop)
  // The private Desktop bundle ships alongside the CLI in the packaged runtime.
  await mkdir(join(desktop, 'node_modules/@deepseek-ai'), { recursive: true })
  await symlink(join(engine, 'apps/desktop-host'), join(desktop, 'node_modules/@deepseek-ai/dsh-desktop-host'), 'junction')
  for (const surface of ['web', 'desktop']) {
    await t.test(surface, async t => check(t, surface, home, workspace))
  }
})

async function check(t, surface, home, workspace) {
  const {
    boot, loadProfile, PluginPackages, createRuntimeResolution, composeEntries, recomposeProfile,
  } = await import('@deepseek-ai/dsh-app-boot')
  const { provideCmdline } = await import('@deepseek-ai/dsh-cmdline')
  const profile = loadProfile('search-test', surface, installAnchor, home)
  assert.deepEqual(profile.skippedBundles, [])
  const startedBundles = profile.layers.map(layer => layer.packageName)
  assert.deepEqual(startedBundles, [
    '@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app',
    ...(surface === 'desktop' ? ['@deepseek-ai/dsh-desktop-host'] : []),
  ])
  const resolution = await createRuntimeResolution({ installAnchor, home, profile })
  const root = join(profile.dir, 'cordis.yml')
  await writeFile(root, '[]\n')
  // Use in-memory Sessions. Omit JSONL/native locks, compiled RPC contributors,
  // browser transport and their dependents; no listener or model is required.
  const disabled = [
    ...(surface === 'desktop' ? ['remote-config'] : []),
    'typert-loader', 'harness-dev-context', 'authentication-token', 'remote-connection',
    'session-persistence-jsonl', 'session-search-sqlite', 'session-query-sqlite',
    'agent-team', 'tool-agent-team', 'session-checkpoint-policy', 'workspace', 'session-reference', 'session-controller',
    'schedule', 'workspace-controller', 'ui-session-status', 'ui-deliverables', 'deepseek-chat-import',
    'webserver', 'web-runtime', 'hmr', 'client-hmr', 'connection', 'device-hub', 'session-log-download',
    'open-in-app', 'modules', 'directory-picker', 'session-telemetry-otel', 'desktop-product-telemetry', 'product-analytics',
  ]
  const patches = [
    ...profile.layers.flatMap(layer => layer.patches), ...profile.patches,
    ...disabled.map(id => ({ id, disabled: true })),
    { id: 'ui-cua', config: { enabled: false } },
    { insert: [{ id: 'directory-picker-browse', name: '@deepseek-ai/dsh-host-directory-picker-browse' }] },
  ]
  const ctx = await boot('search-test', root, structuredClone(patches), async ctx => {
    ctx.provide('profileContext', {
      name: surface, dir: profile.dir, patchPath: profile.patchPath, installAnchor, home, cwd: workspace,
      startedBundles, overlayPaths: [], telemetryDisabledEnv: '1',
    })
    await ctx.plugin(PluginPackages, { resolution })
    ctx.provide('connection', { fetch: { register: () => () => {} }, rpc: { intercept: () => () => {} } })
    provideCmdline(ctx, { args: [], exit: () => {} })
  })
  t.after(() => ctx.fiber.dispose())
  assert.deepEqual(searchNames(ctx.tools.getAll().map(tool => tool.name)), [])
  assert.equal(ctx.agentPresets.defaultId, 'standard')
  assert.deepEqual((await ctx.agentPresets.list()).map(row => row.id).sort(), presets.toSorted())
  const definitions = composeEntries([patches])
  const presetConfig = id => structuredClone(definitions.find(row => row.id === `preset-${id}`).config)
  if (surface === 'web' && process.env.OLUMI_SEARCH_PERF) {
    await t.test('compare equivalent search results on cold and warm projects', async t => {
      const config = presetConfig('standard')
      config.plugins.find(row => row.id === 'tool-fs-search').config.codeIdleMs = 1500
      await recomposeProfile(ctx, structuredClone([...patches, { id: 'preset-standard', config }]), 'search-test')
      const dir = join(home, 'comparison')
      await mkdir(dir)
      const agent = await session(t, ctx, 'standard', dir)
      console.log(JSON.stringify(await compare({ workspace: dir, call: (name, args) => call(ctx, agent, name, args) })))
      await recomposeProfile(ctx, structuredClone(patches), 'search-test')
    })
  }
  for (const id of presets) {
    await t.test(`${id}: new session and inherited child`, async t => {
      const parent = await session(t, ctx, id, workspace)
      const delegated = await child(t, parent)
      for (const agent of [parent, delegated]) {
        assert.deepEqual(intelligence(await catalog(ctx, agent)), hasSearch.has(id) ? codeNames : [])
        if (hasSearch.has(id)) {
          const params = { file_path: 'visible.ts' }
          const outline = id === 'ptc' ? JSON.parse((await invoke(ctx, agent, 'run_code', {
            code: `inspect(JSON.stringify(await tools.code_outline(${JSON.stringify(params)})))`, description: 'List declarations',
          })).logs[0]) : await invoke(ctx, agent, 'code_outline', params)
          assert.equal(outline.status, 'no_results', JSON.stringify(outline))
        }
        if (hasSearch.has(id)) await search(ctx, agent, filtered)
        else assert.deepEqual(searchNames(await catalog(ctx, agent)), [])
      }
      const rows = presetConfig(id).plugins.filter(row => row.id === 'tool-fs-search')
      assert.deepEqual(rows, hasSearch.has(id) ? [{
        id: 'tool-fs-search', name: '@deepseek-ai/dsh-olumi-search', config: { sampleOverCapGlobResults: false },
      }] : [])
    })
  }

  if (surface === 'web') {
    const fixture = {
      ctx, home, create: (test, dir) => session(test, ctx, 'standard', dir), child,
      invoke: (...args) => invoke(ctx, ...args), call: (...args) => call(ctx, ...args),
    }
    await t.test('code intelligence', t => exercise(t, fixture))
    await t.test('isolation and recovery', t => failures(t, fixture))
    await t.test('read and analyzer boundaries', t => regress(t, fixture))
    for (const id of ['standard', 'ptc']) await t.test(`${id}: restricted child cannot discover or invoke navigation`, async t => {
      const parent = await session(t, ctx, id, workspace)
      for (const denied of ['read', 'grep']) {
        const restricted = await child(t, parent, undefined, { deny: [denied] })
        assert.deepEqual(intelligence(await catalog(ctx, restricted)), [])
        const result = id === 'ptc' ? await call(ctx, restricted, 'run_code', {
          code: `try { inspect(JSON.stringify(await tools.code_outline({file_path:'visible.ts'}))) } catch { inspect('denied') }`,
          description: 'Try to call a restricted tool',
        }) : await call(ctx, restricted, 'code_outline', { file_path: 'visible.ts' })
        if (id === 'ptc') assert.ok(result.isError || result.value.logs[0].trimEnd() === 'denied', JSON.stringify(result.value))
        else assert.equal(result.isError, true)
      }
      assert.deepEqual(intelligence(await catalog(ctx, parent)), codeNames)
    })
  }

  await t.test('non-tool search, direct read, bash and other processes retain their own behavior', async t => {
    const parent = await session(t, ctx, 'standard', workspace)
    const scope = await ctx.workspaceFiles.scopeOf(parent.session.header.id)
    const files = await ctx.workspaceFiles.search(scope, { path: workspace }, {
      query: '.ts', excludedPaths: [], includeHidden: true, respectGitignore: false,
    }, AbortSignal.timeout(10000))
    assert.deepEqual(files.matches.map(match => match.path).sort(), both)
    const read = await invoke(ctx, parent, 'read', { file_path: 'ignored.ts' })
    assert.equal(read.lines[0].text, 'needle')
    const bash = await invoke(ctx, parent, 'bash', { command: `printf '%s\\n' *.ts`, description: 'List TypeScript files' })
    assert.equal(bash.exitCode, 0, bash.stderr.text)
    assert.deepEqual(bash.stdout.text.trim().split('\n').sort(), both)
    const { resolveRgPath } = await import('@deepseek-ai/dsh-util-ripgrep')
    const proc = ctx.subprocess.spawn({
      argv: [await resolveRgPath(), '--no-config', '--files', '--glob=*.ts', '--sort=modified', '--no-ignore', '--hidden'],
      cwd: workspace, stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } }, graceMs: 1000,
    })
    assert.equal((await proc.done).exitCode, 0)
    assert.deepEqual(proc.collected.stdout.readFrom(0).text.trim().split('\n').sort(), both)
  })

  await t.test('reload respects custom presets, retains old sessions and restores the original search', async t => {
    const previous = await session(t, ctx, 'standard', workspace)
    const standard = presetConfig('standard')
    standard.plugins.find(row => row.id === 'tool-fs-search').config.enabled = false
    const custom = presetConfig('cordis')
    custom.plugins = custom.plugins.filter(row => row.id !== 'tool-fs-search')
    const reload = async overrides => {
      const result = await recomposeProfile(ctx, structuredClone([...patches, ...overrides]), 'search-test')
      assert.deepEqual(result, { warnings: [] })
    }
    await reload([{ id: 'preset-standard', config: standard }, { id: 'preset-cordis', config: custom }])
    const disabled = await session(t, ctx, 'standard', workspace)
    assert.deepEqual(intelligence(await catalog(ctx, disabled)), [])
    await search(ctx, disabled, both)
    await search(ctx, await child(t, disabled), both)
    assert.deepEqual(searchNames(await catalog(ctx, await session(t, ctx, 'cordis', workspace))), [])
    assert.deepEqual(intelligence(await catalog(ctx, await session(t, ctx, 'cordis', workspace))), [])
    assert.deepEqual(searchNames(await catalog(ctx, await child(t, previous, 'cordis'))), [])
    await search(ctx, await child(t, previous), filtered)
    Object.assign(standard.plugins.find(row => row.id === 'tool-fs-search').config, { enabled: true, codeIntelligence: false })
    await reload([{ id: 'preset-standard', config: standard }])
    const textOnly = await session(t, ctx, 'standard', workspace)
    await search(ctx, textOnly, filtered)
    assert.deepEqual(intelligence(await catalog(ctx, textOnly)), [])
    assert.deepEqual(intelligence(await catalog(ctx, await child(t, textOnly))), [])
    await reload([])
    assert.deepEqual(intelligence(await catalog(ctx, await session(t, ctx, 'standard', workspace))), codeNames)
    await search(ctx, disabled, both)
    await search(ctx, await session(t, ctx, 'standard', workspace), filtered)
  })

  await t.test('rule failures stop before spawn, identify the file in host logs and recover', async t => {
    const agent = await session(t, ctx, 'standard', workspace)
    const file = join(workspace, '.dshignore')
    const warnings = t.mock.method(ctx.logger, 'warn', () => {})
    const spawn = t.mock.method(ctx.subprocess, 'spawn')
    try {
      await writeFile(file, 'x'.repeat(16385))
      const result = await call(ctx, agent, 'glob', { pattern: '*' })
      assert.equal(result.error?.info?.code, 'SEARCH_FAILED')
      assert.equal(spawn.mock.callCount(), 0)
      assert.match(JSON.stringify(warnings.mock.calls.map(c => c.arguments)), /\.dshignore.*16 KiB/)
      if (process.getuid?.() > 0) {
        await chmod(file, 0)
        const unreadable = await call(ctx, agent, 'grep', { pattern: 'needle' })
        assert.equal(unreadable.error?.info?.code, 'SEARCH_FAILED')
        assert.match(JSON.stringify(warnings.mock.calls.at(-1).arguments), /\.dshignore.*EACCES/)
        assert.equal(spawn.mock.callCount(), 0)
      }
    } finally {
      await chmod(file, 0o600)
      await writeFile(file, 'ignored.ts\n')
    }
    await search(ctx, agent, filtered)
  })

  await t.test('in-flight cancellation and a preset deadline release temporary rules', async t => {
    const config = presetConfig('standard')
    const file = join(workspace, '.dshignore')
    await writeFile(file, '*.ts\n!visible.ts\n')
    t.after(() => writeFile(file, 'ignored.ts\n'))
    const controller = new AbortController()
    const original = ctx.subprocess.spawn.bind(ctx.subprocess)
    const files = []
    t.mock.method(ctx.subprocess, 'spawn', spec => {
      const option = spec.argv.find(arg => arg.startsWith('--ignore-file='))
      // Hold rg on an open stdin in this fixture so the real deadline, not disk speed, determines the outcome.
      const handle = original(option ? { ...spec, stdio: { ...spec.stdio, stdin: 'pipe' } } : spec)
      if (option) {
        files.push(option.slice('--ignore-file='.length))
        if (files.length === 1) controller.abort()
      }
      return handle
    })
    const agent = await session(t, ctx, 'standard', workspace)
    const cancelled = await call(ctx, agent, 'grep', { pattern: 'needle' }, controller.signal)
    assert.equal(cancelled.error?.info?.code, 'SEARCH_ABORTED')
    assert.equal(files.length, 1)
    assert.equal(existsSync(files[0]), false)
    config.plugins.find(row => row.id === 'tool-fs-search').config.timeoutMs = 250
    await recomposeProfile(ctx, structuredClone([...patches, { id: 'preset-standard', config }]), 'search-test')
    const bounded = await session(t, ctx, 'standard', workspace)
    const timed = await call(ctx, bounded, 'grep', { pattern: 'needle' })
    assert.equal(timed.error?.info?.code, 'TOOL_TIMEOUT')
    assert.equal(files.length, 2)
    assert.equal(existsSync(files[1]), false)
    // Exercise recovery, not a requirement that a cold worker starts in 250 ms.
    // The original and deadline-limited presets share this workspace and policy.
    assert.equal((await invoke(ctx, agent, 'code_outline', { file_path: 'visible.ts' })).status, 'no_results')
    const timeout = t.mock.method(ctx.fs, 'readBytes', async (_target, signal) => {
      signal.throwIfAborted()
      await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
    })
    const code = await call(ctx, bounded, 'code_diagnostics', { file_path: 'visible.ts' })
    assert.ok(code.error?.info?.code === 'TOOL_TIMEOUT' || code.value?.status === 'cancelled')
    timeout.mock.restore()
    assert.equal((await invoke(ctx, bounded, 'code_outline', { file_path: 'visible.ts' })).status, 'no_results')
  })

  await t.test('a custom raw output limit still fails instead of returning partial paths', async t => {
    const config = presetConfig('standard')
    config.plugins.find(row => row.id === 'tool-fs-search').config.rawOutputMaxBytes = 3
    await recomposeProfile(ctx, structuredClone([...patches, { id: 'preset-standard', config }]), 'search-test')
    const agent = await session(t, ctx, 'standard', workspace)
    for (const name of ['glob', 'grep']) {
      const result = await call(ctx, agent, name, { pattern: name === 'glob' ? '*.ts' : 'needle' })
      assert.equal(result.error?.info?.code, 'SEARCH_RAW_OUTPUT_OVERFLOW')
    }
  })
}

async function session(t, ctx, id, workspace) {
  const handle = await ctx.agents.create({
    sessionId: randomUUID(), meta: { cwd: workspace, agentPreset: id },
    setup: async scope => { await ctx.agentPresets.mount(scope, id) },
  })
  t.after(() => handle.dispose())
  return handle.agent
}

async function child(t, parent, agentPreset, toolFilter) {
  const { applyChildComposition, childSessionMeta } = await import('@deepseek-ai/dsh-subagent')
  const handle = await parent.ctx.agents.create({
    sessionId: randomUUID(), meta: childSessionMeta(parent, 1, agentPreset),
    setup: scope => applyChildComposition(scope, parent, { agentPreset, toolFilter }),
  })
  t.after(() => handle.dispose())
  assert.equal(handle.agent.session.header.parentSession, parent.session.header.id)
  assert.equal(handle.agent.session.header.agentPreset, agentPreset ?? parent.session.header.agentPreset)
  return handle.agent
}

async function catalog(ctx, agent) {
  const { ToolStep } = await import('@deepseek-ai/dsh-tools/pipeline')
  const { stepToolNames } = await import('@deepseek-ai/dsh-tool-testkit')
  return stepToolNames(await ctx.systemPrompt.assemble({ scope: agent, agent, toolStep: ToolStep.capture(ctx.tools, agent) }))
}

async function call(ctx, agent, name, args, signal = AbortSignal.timeout(10000)) {
  const { executeModelToolFixture } = await import('@deepseek-ai/dsh-tool-testkit')
  return executeModelToolFixture(ctx, { callId: randomUUID(), signal, name, arguments: args, agent })
}

async function invoke(ctx, agent, name, args) {
  const result = await call(ctx, agent, name, args)
  assert.equal(result.isError, false, `${name}: ${JSON.stringify(result.value)}`)
  return result.value
}

async function search(ctx, agent, expected) {
  assert.deepEqual(searchNames(await catalog(ctx, agent)), ['glob', 'grep'])
  let glob, grep
  if (agent.session.header.agentPreset === 'ptc') {
    const { logs } = await invoke(ctx, agent, 'run_code', {
      code: `inspect(JSON.stringify([await tools.glob({pattern:'*.ts'}),await tools.grep({pattern:'needle',include:'*.ts'})]))`,
      description: 'Search via program bindings',
    })
    ;[glob, grep] = JSON.parse(logs[0])
  } else {
    glob = await invoke(ctx, agent, 'glob', { pattern: '*.ts' })
    grep = await invoke(ctx, agent, 'grep', { pattern: 'needle', include: '*.ts' })
  }
  assert.deepEqual(glob.paths.toSorted(), expected)
  assert.deepEqual(grep.matches.map(match => match.path).sort(), expected)
}
