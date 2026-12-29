import { spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parser } from '@lezer/python'
import { createMessageConnection, type MessageConnection } from 'vscode-jsonrpc/node.js'
import type { Answer, Backend, Files, Hit, Query } from './protocol.ts'

type Position = { line: number; character: number }
type Range = { start: Position; end: Position }
type Location = { uri: string; range: Range }
type Diagnostic = { range: Range; severity?: number; message: string; code?: string | number }

// This runs only in the child. Node 24 freezes path.resolve under --permission;
// Pyright's bundled Yarn filesystem derives a writable path object from it.
// Give that CJS import a copy, never change Node's own path or the host process.
// Node 24's permission model does not yet cover networking.
const bootstrap = `
  const path = require('node:path')
  require.cache.path = { loaded: true, exports: { ...path, posix: { ...path.posix }, win32: { ...path.win32 } } }
  const deny = () => { throw new Error('Networking disabled') }
  const net = require('node:net')
  net.Socket.prototype.connect = net.Server.prototype.listen = deny
  require('node:dgram').createSocket = deny
  for (const dns of [require('node:dns'), require('node:dns/promises')]) {
    for (const key of Object.keys(dns)) if (/^(lookup|resolve|reverse|Resolver)/.test(key)) dns[key] = deny
  }
  require(process.argv[1])
`

function source(path: string) {
  return /\.pyi?$/u.test(path) && !/[\\:\0]/u.test(path) && !path.split('/').some(part => !part || part === '.' || part === '..')
}

// Never materialize the original settings. In particular, no extends, import
// paths, interpreter, venv, executable or plugin choices cross this boundary.
function configuration(files: Files) {
  const json = files.get('pyrightconfig.json')
  let settings: Record<string, unknown> = {}
  if (json !== undefined) {
    try {
      const parsed: unknown = JSON.parse(json.replace(/^\uFEFF/u, ''))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      settings = parsed as Record<string, unknown>
    } catch {
      return
    }
  } else {
    let section = false
    for (const line of files.get('pyproject.toml')?.split(/\r?\n/u) ?? []) {
      if (line.trimStart().startsWith('[')) section = /^\s*\[tool\.pyright\]\s*(?:#.*)?$/u.test(line)
      if (!section) continue
      const option = /^\s*(typeCheckingMode|pythonVersion)\s*=\s*(["'])([\w.]+)\2\s*(?:#.*)?$/u.exec(line)
      if (option?.[1]) settings[option[1]] = option[3]
    }
  }
  const { typeCheckingMode, pythonVersion } = settings
  if (typeCheckingMode !== undefined && (typeof typeCheckingMode !== 'string' || !['off', 'basic', 'standard', 'strict'].includes(typeCheckingMode))) return
  if (pythonVersion !== undefined && (typeof pythonVersion !== 'string' || !/^3\.\d{1,2}$/u.test(pythonVersion))) return
  return JSON.stringify({ include: ['.'], typeCheckingMode, pythonVersion })
}

function hit(path: string, { start, end }: Range, kind: Hit['kind']): Hit {
  return { path, kind, line: start.line + 1, column: start.character + 1, endLine: end.line + 1, endColumn: end.character + 1 }
}

async function diagnostics(rpc: MessageConnection, path: string, uri: string): Promise<Answer> {
  // A pull following didChange is scoped to this request, unlike unsolicited
  // publishDiagnostics which can still describe an earlier dependency version.
  const report = await rpc.sendRequest<{ kind: string; items?: Diagnostic[] } | null>('textDocument/diagnostic', { textDocument: { uri } })
  if (report?.kind !== 'full' || !Array.isArray(report.items)) {
    return { status: 'not_ready', hits: [], reason: 'Pyright has not produced a full diagnostic report' }
  }
  const hits = report.items.map(d => ({
    ...hit(path, d.range, 'diagnostic'), source: 'Pyright', ...(d.code === undefined ? {} : { code: d.code }),
    severity: ['unknown', 'error', 'warning', 'information', 'hint'][d.severity ?? 0] ?? 'unknown',
    message: /(?:file:|[A-Za-z]:[\\/]|\/[^/\s]+\/)/u.test(d.message) ? 'Pyright diagnostic (path omitted)' : d.message.slice(0, 512),
  }))
  return { status: 'ok', hits }
}

// Pyright treats the imported name and its local `as` binding as separate
// reference sets. Follow only adjacent bindings of actual import references.
function aliases(text: string) {
  const bindings = new Map<string, Position>()
  let line = 0
  let offset = 0
  function position(index: number): Position {
    while (offset < index) {
      const newline = text.indexOf('\n', offset)
      if (newline < 0 || newline >= index) break
      offset = newline + 1
      line++
    }
    return { line, character: index - offset }
  }
  parser.parse(text).iterate({ enter(node) {
    if (node.name !== 'as' || node.node.parent?.name !== 'ImportStatement') return
    const name = node.node.prevSibling
    const alias = node.node.nextSibling
    if (name?.name === 'VariableName' && alias?.name === 'VariableName') {
      bindings.set(JSON.stringify(position(name.from)), position(alias.from))
    }
  } })
  return bindings
}

async function navigate(rpc: MessageConnection, files: Files, paths: Map<string, string>, uri: string, q: Query) {
  const definitions = await rpc.sendRequest<Location[] | null>('textDocument/definition', {
    textDocument: { uri }, position: { line: q.line - 1, character: q.column - 1 },
  })
  const hits = new Map<string, Hit>()
  const pending = new Map<string, { uri: string; position: Position }>()
  const imports = new Map<string, ReturnType<typeof aliases>>()
  function collect({ uri, range }: Location, kind: 'definition' | 'reference') {
    const path = paths.get(uri)
    if (!path) return
    const key = JSON.stringify([uri, range.start.line, range.start.character])
    if (hits.has(key)) return
    hits.set(key, hit(path, range, kind))
    if (kind === 'definition') pending.set(key, { uri, position: range.start })
    else {
      if (!imports.has(path)) imports.set(path, aliases(files.get(path) ?? ''))
      const alias = imports.get(path)?.get(JSON.stringify({ line: range.start.line, character: range.start.character }))
      if (alias) pending.set(JSON.stringify([uri, alias.line, alias.character]), { uri, position: alias })
    }
  }
  for (const location of definitions ?? []) collect(location, 'definition')
  if (q.action === 'references') {
    for (const { uri, position } of pending.values()) {
      const references = await rpc.sendRequest<Location[] | null>('textDocument/references', {
        textDocument: { uri }, position, context: { includeDeclaration: true },
      })
      for (const location of references ?? []) collect(location, 'reference')
    }
  }
  return [...hits.values()]
}

function start(root: string) {
  // Resolving a virtual ASAR path in the child would require read access to
  // the entire app archive. Only expose the shipped Pyright directory instead.
  const resolved = createRequire(import.meta.url).resolve('pyright/langserver.index.js')
  const entry = process.versions.electron ? resolved.replace(/([\\/])app\.asar(?=[\\/])/u, '$1app.asar.unpacked') : resolved
  if (root.includes('*') || entry.includes('*')) throw new Error('Unsafe permission scope')
  const child = spawn(process.execPath, [
    '--permission', '--no-global-search-paths', `--allow-fs-read=${root}`, `--allow-fs-read=${dirname(entry)}`,
    '--input-type=commonjs', '-e', bootstrap, '--', entry, '--stdio',
  ], {
    cwd: root, env: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {},
    stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
  })
  const rpc = createMessageConnection(child.stdout, child.stdin)
  const closed = new Promise<void>(resolve => child.once('close', () => { rpc.dispose(); resolve() }))
  let stopped = false
  const stop = () => {
    if (stopped) return
    stopped = true
    rpc.dispose()
    if (child.pid && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
  }
  child.once('error', stop)
  rpc.onClose(stop)
  rpc.onError(stop)
  rpc.listen()
  return { rpc, stop, closed }
}

/** @returns A serial, isolated Pyright instance for one authorized project. */
export function createBackend(): Backend {
  let root: string | undefined
  let session: ReturnType<typeof start> | undefined
  const paths = new Map<string, string>()
  const texts = new Map<string, string>()
  let version = 1
  let config: string | undefined
  let active: { controller: AbortController; done: Promise<void> } | undefined

  function exit() {
    session?.stop()
    if (root) rmSync(root, { recursive: true, force: true })
  }

  async function reset() {
    const previous = session
    session = undefined
    previous?.stop()
    await previous?.closed
    exit()
    process.off('exit', exit)
    root = undefined
    paths.clear()
    texts.clear()
  }

  async function initialize(files: Files, settings: string, signal: AbortSignal) {
    root = mkdtempSync(join(realpathSync(tmpdir()), 'olumi-pyright-'))
    process.once('exit', exit)
    for (const [path, text] of files) {
      signal.throwIfAborted()
      if (!source(path)) continue
      const file = join(root, path)
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, text, { flag: 'wx' })
      paths.set(pathToFileURL(file).href, path)
      texts.set(path, text)
    }
    await writeFile(join(root, 'pyrightconfig.json'), settings, { flag: 'wx' })
    signal.throwIfAborted()
    config = settings
    const current = session = start(root)
    void current.closed.then(() => {
      if (session === current && !active) return reset()
    }).catch(() => {})
    const { rpc } = current
    const rootUri = pathToFileURL(root).href
    await rpc.sendRequest('initialize', {
      processId: process.pid, rootUri, workspaceFolders: [{ name: 'project', uri: rootUri }],
      capabilities: { workspace: { workspaceFolders: true }, textDocument: { diagnostic: {} } },
    })
    await rpc.sendNotification('initialized', {})
    for (const [uri, path] of paths) {
      await rpc.sendNotification('textDocument/didOpen', {
        textDocument: { uri, languageId: 'python', version, text: files.get(path) },
      })
    }
  }

  async function update(files: Files, signal: AbortSignal) {
    for (const [uri, path] of paths) {
      signal.throwIfAborted()
      const text = files.get(path)
      if (!session || !root || text === undefined) throw new Error('Python project changed')
      if (text === texts.get(path)) continue
      await writeFile(join(root, path), text)
      await session.rpc.sendNotification('textDocument/didChange', {
        textDocument: { uri, version: ++version }, contentChanges: [{ text }],
      })
      texts.set(path, text)
    }
  }

  return {
    async dispose() {
      active?.controller.abort()
      await active?.done
      await reset()
    },
    async query(files: Files, q: Query, request: AbortSignal) {
      request.throwIfAborted()
      if (!source(q.path) || !files.has(q.path)) return { status: 'unavailable', hits: [], reason: 'Not a project source' }
      if (q.action === 'implementations') return { status: 'unsupported', hits: [], reason: 'Pyright does not support implementation queries' }
      const controller = new AbortController()
      const signal = AbortSignal.any([controller.signal, request])
      const done = Promise.withResolvers<void>()
      active = { controller, done: done.promise }
      const abort = () => session?.stop()
      signal.addEventListener('abort', abort, { once: true })
      try {
        // Rebuild this private project when the import graph gains/loses files;
        // do not retain a removed or newly unauthorized module in the mirror.
        const sources = [...files.keys()].filter(source)
        const settings = configuration(files)
        if (session && (settings !== config || sources.length !== texts.size || sources.some(path => !texts.has(path)))) await reset()
        signal.throwIfAborted()
        if (!settings) return { status: 'not_ready', hits: [], reason: 'Cannot read Python configuration. Check the root Pyright settings.' }
        if (!session) await initialize(files, settings, signal)
        else await update(files, signal)
        signal.throwIfAborted()
        if (!session || !root) throw new Error('Python service stopped')
        const uri = pathToFileURL(join(root, q.path)).href
        if (q.action === 'diagnostics') return await diagnostics(session.rpc, q.path, uri)
        const hits = await navigate(session.rpc, files, paths, uri, q)
        return hits.length ? { status: 'ok', hits } : { status: 'unsupported', hits, reason: 'No matching Python symbol in scope' }
      } catch {
        await reset()
        signal.throwIfAborted()
        throw new Error('Pyright query failed')
      } finally {
        signal.removeEventListener('abort', abort)
        active = undefined
        done.resolve()
      }
    },
  }
}
