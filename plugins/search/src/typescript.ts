import { readFileSync } from 'node:fs'
import { dirname, join, posix } from 'node:path'
import ts from 'typescript'
import type { Answer, Backend, Files, Hit, Query, Span } from './protocol.ts'

const root = '/project/'
const cwd = '/project'
const libDir = dirname(ts.getDefaultLibFilePath({}))
const defaults: ts.CompilerOptions = {
  allowJs: true, checkJs: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler,
}

// The virtual /lib namespace cannot overlap an authorized /project entry. Only a
// single bundled standard-library basename may reach the physical filesystem.
function readLibrary(name: string): string | undefined {
  const match = /^\/lib\/(lib(?:\.[a-z0-9]+)*\.d\.ts)$/u.exec(name)
  if (!match?.[1]) return
  try {
    return readFileSync(join(libDir, match[1]), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

interface Directory { files: string[]; directories: string[] }

// Pinned TS 5.9.3 exposes its own include/exclude matcher at runtime, not in
// typescript.d.ts. Supply virtual entries instead of using ts.sys.readDirectory.
const { matchFiles } = ts as typeof ts & {
  matchFiles(this: void, path: string, extensions: readonly string[] | undefined, excludes: readonly string[] | undefined,
    includes: readonly string[] | undefined, caseSensitive: boolean, cwd: string, depth: number | undefined,
    entries: (path: string) => Directory, realpath: (path: string) => string): string[]
}

function directoryHost(files: Files) {
  const tree = new Map<string, Directory>()
  function ensure(dir: string): Directory {
    const entry = tree.get(dir)
    if (entry) return entry
    const result: Directory = { files: [], directories: [] }
    tree.set(dir, result)
    if (dir !== cwd) ensure(posix.dirname(dir)).directories.push(posix.basename(dir))
    return result
  }
  for (const name of files.keys()) ensure(posix.dirname(root + name)).files.push(posix.basename(name))
  const entries = (dir: string) => tree.get(posix.resolve(cwd, dir)) ?? { files: [], directories: [] }
  const readDirectory: NonNullable<ts.LanguageServiceHost['readDirectory']> = (path, extensions, excludes, includes, depth) =>
    matchFiles(path, extensions, excludes, includes, true, cwd, depth, entries, name => name)
  return { readDirectory, getDirectories: (path: string) => entries(path).directories }
}

function project(files: Files, host: ts.ParseConfigFileHost): ts.ParsedCommandLine | undefined {
  const config = ['tsconfig.json', 'jsconfig.json'].find(path => files.has(path))
  if (!config) {
    const fileNames = [...files.keys()].filter(path => /\.(?:[cm]?[jt]s|[jt]sx)$/iu.test(path)).map(path => root + path)
    return { options: defaults, fileNames, errors: [] }
  }
  const parsed = ts.getParsedCommandLineOfConfigFile(root + config, undefined, host)
  if (!parsed || parsed.errors.length) return
  // No tsserver, plugin loader, automatic type acquisition or emit.
  delete parsed.options.plugins
  return parsed
}

function span(file: ts.SourceFile, { start, length }: ts.TextSpan): Span {
  const from = file.getLineAndCharacterOfPosition(start)
  const to = file.getLineAndCharacterOfPosition(start + length)
  return {
    path: file.fileName.slice(root.length), line: from.line + 1, column: from.character + 1,
    endLine: to.line + 1, endColumn: to.character + 1,
  }
}

function message(d: ts.Diagnostic): string {
  // Resolution errors can quote rejected imports (including absolute paths).
  // Do not try to parse paths out of arbitrary user-controlled diagnostic text.
  if ([2307, 2688, 2792, 6053, 7016].includes(d.code)) return 'Cannot resolve dependency in the authorized project.'
  const text = ts.flattenDiagnosticMessageText(d.messageText, ' ')
  return /[/\\]/u.test(text) ? `TS${d.code}: diagnostic containing a path omitted.` : text.slice(0, 512)
}

function search(service: ts.LanguageService, files: Files, q: Query): Answer {
  const name = root + q.path
  const program = service.getProgram()
  const file = program?.getSourceFile(name)
  if (!file || !program || !files.has(q.path)) return { status: 'not_ready', hits: [], reason: 'File outside TypeScript project' }
  if (q.action === 'diagnostics') {
    const hits: Hit[] = []
    for (const d of [...service.getSyntacticDiagnostics(name), ...service.getSemanticDiagnostics(name)]) {
      if (d.file !== file || d.start === undefined) continue
      hits.push({
        ...span(file, { start: d.start, length: d.length ?? 0 }), kind: 'diagnostic',
        code: d.code, source: 'typescript', severity: ts.DiagnosticCategory[d.category].toLowerCase(),
        message: message(d),
      })
    }
    return { status: 'ok', hits }
  }
  const start = file.getLineStarts()[q.line - 1]
  if (start === undefined || q.column < 1 || start + q.column - 1 > file.getLineEndOfPosition(start)) {
    return { status: 'failed', hits: [], reason: 'Invalid position' }
  }
  const position = start + q.column - 1
  const hits = new Map<string, Hit>()
  const allowed = (path: string) => path.startsWith(root) && files.has(path.slice(root.length))
  const add = (entry: ts.DocumentSpan, kind: Hit['kind']) => {
    if (!allowed(entry.fileName)) return
    const target = program.getSourceFile(entry.fileName)
    if (!target) return
    // TS 5.9 also reports renamed imports of both the interface and the class
    // as implementations, tagged with the *target* kind rather than 'alias'.
    if (kind === 'implementation' && target.statements.some(statement =>
      statement.pos <= entry.textSpan.start && entry.textSpan.start < statement.end
      && (ts.isImportDeclaration(statement) || ts.isImportEqualsDeclaration(statement) || ts.isExportDeclaration(statement)))) return
    const key = `${entry.fileName}:${entry.textSpan.start}`
    if (!hits.has(key) || kind === 'definition') hits.set(key, { kind, ...span(target, entry.textSpan) })
  }
  // Starting at a renamed import can restrict TS to just that local alias.
  // Follow a unique verified definition, never an unresolved alias or a guess.
  const definitions = service.getDefinitionAtPosition(name, position) ?? []
  const verified = definitions.filter(d => !d.unverified && d.kind !== ts.ScriptElementKind.alias && allowed(d.fileName))
  const target = definitions.length === 1 ? verified[0] : undefined
  const origin = target?.fileName ?? name
  const offset = target?.textSpan.start ?? position
  if (q.action === 'definition') {
    for (const entry of verified) add(entry, 'definition')
  } else if (q.action === 'references') {
    for (const group of service.findReferences(origin, offset) ?? []) {
      // isDefinition can be absent when starting at a use rather than a declaration.
      if (group.definition.kind !== ts.ScriptElementKind.alias) add(group.definition, 'definition')
      for (const entry of group.references) add(entry, entry.isDefinition ? 'definition' : 'reference')
    }
  } else {
    for (const entry of service.getImplementationAtPosition(origin, offset) ?? []) add(entry, 'implementation')
  }
  return hits.size ? { status: 'ok', hits: [...hits.values()] }
    : { status: 'unsupported', hits: [], reason: 'No matching TypeScript symbol in scope' }
}

/** @returns a synchronous TypeScript project behind the asynchronous worker protocol. */
export function createBackend(): Backend {
  let service: ts.LanguageService | undefined
  let active: AbortSignal | undefined
  let disposed = false
  const libraries = new Map<string, string>()
  const versions = new Map<string, string>()
  let revision = 0
  let snapshot: Files = new Map()

  function readFile(name: string) {
    if (name.startsWith(root)) return snapshot.get(name.slice(root.length))
    if (libraries.has(name)) return libraries.get(name)
    const text = readLibrary(name)
    if (text !== undefined) libraries.set(name, text)
    return text
  }

  function initialize() {
    const host = {
      ...directoryHost(snapshot),
      getCurrentDirectory: () => cwd,
      fileExists: (name: string) => readFile(name) !== undefined,
      readFile,
    }
    const config = project(snapshot, { ...host, useCaseSensitiveFileNames: true, onUnRecoverableConfigFileDiagnostic() {} })
    if (!config) return
    return ts.createLanguageService({
      ...host,
      useCaseSensitiveFileNames: () => true,
      getCancellationToken: () => ({ isCancellationRequested: () => active?.aborted ?? false }),
      getCompilationSettings: () => config.options,
      getScriptFileNames: () => config.fileNames,
      getProjectReferences: () => config.projectReferences,
      getProjectVersion: () => String(revision),
      getScriptVersion: name => versions.get(name) ?? '0',
      getScriptSnapshot(name) {
        const text = readFile(name)
        return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text)
      },
      getDefaultLibFileName: options => `/lib/${ts.getDefaultLibFileName(options)}`,
    })
  }

  function update(files: Files) {
    // A changed file set can resolve a previously missing import. Forget the
    // old resolution graph then; ordinary edits reuse unchanged documents.
    let rebuild = files.size !== snapshot.size
    let changed = rebuild
    for (const [path, text] of files) {
      if (snapshot.get(path) === text) continue
      changed = true
      if (!snapshot.has(path) || path.endsWith('.json')) rebuild = true
      versions.set(root + path, String(revision + 1))
    }
    if (!changed) return
    revision++
    if (rebuild) {
      service?.dispose()
      service = undefined
      for (const path of snapshot.keys()) if (!files.has(path)) versions.delete(root + path)
    }
    snapshot = new Map(files)
  }

  return {
    // oxlint-disable-next-line typescript/require-await -- synchronous service errors must reject like the LSP backend.
    async query(files, q, signal) {
      signal.throwIfAborted()
      if (disposed) return { status: 'unavailable', hits: [], reason: 'TypeScript service closed' }
      active = signal
      try {
        update(files)
        signal.throwIfAborted()
        service ??= initialize()
        if (!service) return { status: 'not_ready', hits: [], reason: 'Cannot resolve TypeScript configuration in scope' }
        const answer = search(service, snapshot, q)
        signal.throwIfAborted()
        return answer
      } catch (error) {
        // Synchronization may have stopped after recording the project version.
        service?.dispose()
        service = undefined
        signal.throwIfAborted()
        throw error
      } finally {
        active = undefined
      }
    },
    dispose() {
      disposed = true
      service?.dispose()
      service = undefined
      snapshot = new Map()
      versions.clear()
      libraries.clear()
    },
  }
}
