// Run after package:mac or package:mac --development, before changing build inputs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const engine = join(root, '.olumi/engine')
// Use the record printed by trace, not a second, unchecked read of build.json.
const { command, artifacts } = JSON.parse(execFileSync(process.execPath, ['scripts/cli.mjs', 'trace'], { cwd: root }))
assert.ok(['mac', 'mac-development'].includes(command), 'Expected a staged macOS build')
assert.equal(artifacts.mac.path, `apps/desktop/.desktop-build/targets/mac-${process.arch}/local-install/olumi.app`)
const archive = join(engine, artifacts.mac.path, 'Contents/Resources/app.asar')
assert.equal(realpathSync(archive), archive)

// Only the extractor comes from the build tools. Never import the plugin in this process.
const desktop = createRequire(join(engine, 'apps/desktop/package.json'))
const builder = createRequire(desktop.resolve('app-builder-lib/package.json'))
using temp = mkdtempDisposableSync(join(tmpdir(), 'olumi-packaged-search-'))
const home = realpathSync(temp.path)
const dsh = join(home, 'app/dsh')
builder('@electron/asar').extractAll(archive, join(home, 'app'))
assert.equal(realpathSync(dsh), dsh)
execFileSync(process.execPath, [
  '--permission', `--allow-fs-read=${dsh}`, '--no-global-search-paths',
  '--experimental-import-meta-resolve', '--input-type=module',
], {
  cwd: dsh, env: { HOME: home, TMPDIR: home, DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents') },
  stdio: ['pipe', 'inherit', 'inherit'],
  input: `
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'
    import { readFileSync, realpathSync } from 'node:fs'
    import { registerHooks } from 'node:module'
    import { relative } from 'node:path'

    const files = new Set()
    function local(url) {
      const path = relative(process.cwd(), realpathSync(new URL(url)))
      assert.ok(path.startsWith('node_modules/'), 'Resolved outside packaged DSH: ' + path)
      files.add(path)
      return path
    }
    registerHooks({ load(url, context, next) {
      if (!url.startsWith('node:')) local(url)
      return next(url, context)
    } })

    const preset = import.meta.resolve('@deepseek-ai/dsh-sdk-preset/package.json')
    const name = '@deepseek-ai/dsh-olumi-search'
    assert.ok(JSON.parse(readFileSync(local(preset))).dependencies[name])
    const entry = import.meta.resolve(name, preset)
    const plugin = await import(entry)
    assert.equal(plugin.name, 'olumi-search')
    assert.equal(typeof plugin.apply, 'function')
    const manifest = JSON.parse(readFileSync(local(import.meta.resolve(name + '/package.json', preset))))
    const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).sort()
    for (const dep of dependencies) {
      // Pyright's main is a CLI, not an importable library. Run its LSP below.
      if (dep === 'pyright') local(import.meta.resolve('pyright/langserver.index.js', entry))
      else if (dep === 'vscode-jsonrpc') await import(import.meta.resolve('vscode-jsonrpc/node.js', entry))
      else await import(import.meta.resolve(dep, entry))
    }

    const hash = createHash('sha256')
    for (const file of [...files].sort()) hash.update(file).update(createHash('sha256').update(readFileSync(file)).digest())
    console.log(JSON.stringify({ entry: local(entry), dependencies, files: files.size, sha256: hash.digest('hex') }))
  `,
})

// Exercise the original ASAR (not its extracted copy), including worker and
// language-server resolution under the staged Electron executable in Node mode.
const workspace = join(home, 'workspace')
mkdirSync(workspace)
for (const ext of ['ts', 'js', 'py']) {
  const py = ext === 'py'
  writeFileSync(join(workspace, `lib_${ext}.${ext}`), py ? 'def save():\n    return 42\n' : 'export function save() { return 42 }')
  writeFileSync(join(workspace, `main.${ext}`), py ? 'from lib_py import save\nsave()' : `import {save} from "./lib_${ext}"\nsave()`)
}
const executable = join(engine, artifacts.mac.path, 'Contents/MacOS/DeepSeek Harness')
execFileSync(executable, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict'
  import { subscribe } from 'node:diagnostics_channel'
  import { execFileSync } from 'node:child_process'
  import { existsSync } from 'node:fs'
  import { createRequire } from 'node:module'
  import { pathToFileURL } from 'node:url'
  const runtime = process.argv[1] + '/dsh/'
  const unpacked = process.argv[1] + '.unpacked/dsh/'
  const resolve = createRequire(runtime + 'package.json')
  const load = async name => {
    const path = resolve.resolve('@deepseek-ai/' + name)
    assert.ok(path.startsWith(runtime))
    return import(pathToFileURL(path))
  }
  const { Context } = await load('cordis')
  const rg = await (await load('dsh-util-ripgrep')).resolveRgPath()
  assert.ok(rg.startsWith(unpacked))
  assert.match(execFileSync(rg, ['--version'], { encoding: 'utf8' }), /^ripgrep /)
  const ctx = new Context()
  const tools = new Map([['read', {name:'read'}]])
  ctx.provide('tools', {
    register(tool) { tools.set(tool.name, tool) },
    getRegistration: name => tools.get(name), admitsRegistration: tool => tools.get(tool.name) === tool,
  })
  ctx.provide('systemPrompt', {})
  ctx.provide('subprocess', { supportsLocalExecutionEnv: true })
  ctx.provide('workingDirectory', { ensure: async () => process.cwd() })
  await ctx.plugin((await load('dsh-fs-local')).default, { cwd: process.cwd() })
  const plugin = await ctx.plugin(await load('dsh-olumi-search'), { sampleOverCapGlobResults: false })
  const servers = []
  subscribe('child_process', ({ process: child }) => child.once('spawn', () => {
    if (child.spawnargs.some(arg => arg.endsWith('langserver.index.js'))) servers.push(child)
  }))
  const exec = { agent: { ctx, session: {} }, signal: AbortSignal.timeout(30000) }
  try {
    const ast = await tools.get('ast_grep').execute({ path: 'main.ts', language: 'ts', pattern: 'save()' }, exec)
    assert.equal(ast.results[0]?.line, 2, JSON.stringify(ast))
    for (const ext of ['ts', 'js', 'py']) {
      const result = await tools.get('code_symbol').execute({ file_path: 'main.' + ext, line: 2, column: 1, include_body: true }, exec)
      assert.equal(result.results[0]?.path, 'lib_' + ext + '.' + ext, JSON.stringify(result))
      assert.match(result.results[0].body, /return 42/)
    }
    assert.equal(servers.length, 1)
    const [server] = servers
    assert.ok(server.spawnargs.includes(unpacked + 'node_modules/pyright/langserver.index.js'))
    const mirror = server.spawnargs.find(x => x.startsWith('--allow-fs-read=') && x.includes('olumi-pyright-')).split('=')[1]
    assert.ok(existsSync(mirror))
    await plugin.dispose()
    assert.ok(server.signalCode || server.exitCode !== null)
    assert.equal(existsSync(mirror), false)
    console.log('ASAR search passed: AST, TS, JS, Pyright and unload; Electron', process.versions.electron)
  } finally { await ctx.fiber.dispose() }
`, archive], {
  cwd: workspace, env: { ELECTRON_RUN_AS_NODE: '1', HOME: home, TMPDIR: home, DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents') },
  stdio: 'inherit', timeout: 60000,
})
