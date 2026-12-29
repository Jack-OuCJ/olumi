/** Only the calling Agent's filesystem can supply source, metadata and ignore rules. */
import { basename, dirname, relative, resolve, sep } from 'node:path'
import type FileSystem from '@deepseek-ai/dsh-fs'
import type { FsTarget } from '@deepseek-ai/dsh-fs'
import { GLOB_VCS_EXCLUDES } from '@deepseek-ai/dsh-tool-fs-search'
import ignore from 'ignore'
import { parseRules } from './arguments.ts'

const extensions = new Map([
  ['ts', 'ts'], ['mts', 'ts'], ['cts', 'ts'], ['tsx', 'tsx'],
  ['js', 'js'], ['mjs', 'js'], ['cjs', 'js'], ['jsx', 'jsx'], ['py', 'py'], ['pyi', 'py'],
])

/** @param path - source filename.
 * @returns parser dialect, absent for non-source files.
 */
export function dialect(path: string): string | undefined {
  return extensions.get(/\.([^.]+)$/u.exec(path)?.[1]?.toLowerCase() ?? '')
}

/** Safe to report without exposing the provider's error, paths or file contents. */
export class SearchFailure extends Error {
  readonly status: string
  constructor(status: string, reason: string) {
    super(reason)
    this.status = status
  }
}

function deny(): never {
  throw new SearchFailure('unavailable', 'Not a readable local workspace target. Check permissions or use read on an allowed file.')
}

function changed(): never {
  throw new SearchFailure('retry', 'Workspace changed during analysis. Repeat the query.')
}

function local(path: string): string {
  return path.split(sep).join('/')
}

/** @param fs - local provider, never the filesystem of an execution host.
 * @param cwd - Agent working directory.
 * @param input - user-selected file or subtree.
 * @param semantic - discover the enclosing language project for position queries.
 * @param language - optional structural-search dialect.
 * @param signal - lifetime of this call, including the final freshness check.
 * @returns authorized files and a final check for edits, renames and scope changes.
 */
export async function snapshot(
  fs: FileSystem, cwd: string, input: string, semantic: boolean, language: string | undefined, signal: AbortSignal,
) {
  if (fs.processPathFromHostPath(cwd) !== resolve(cwd)) deny()
  const workspace = await fs.resolve(cwd, { signal })
  const root = fs.processPath(workspace)
  const requested = resolve(root, relative(cwd, resolve(cwd, input)))
  const rel = (path: string) => local(relative(root, path))
  const explicit = rel(requested)
  if (/^(?:\.\.(?:\/|$)|\/)|[\\\0]/u.test(explicit) || explicit.split('/').some(n => GLOB_VCS_EXCLUDES.includes(n))) deny()
  const versions = new Map<string, string | undefined>()
  async function probe(path: string) {
    signal.throwIfAborted()
    const info = await fs.lstat(path, {}, signal)
    if (versions.has(path) && versions.get(path) !== info?.version) changed()
    versions.set(path, info?.version)
    return info
  }
  async function checked(path: string): Promise<FsTarget> {
    const target = await fs.resolve(path, { signal })
    if (!fs.contains(workspace, target) || fs.processPath(target) !== path) deny()
    return target
  }
  const info = await probe(requested)
  if (!info || (info.type !== 'file' && (semantic || info.type !== 'directory'))) deny()
  await checked(requested)
  const single = info.type === 'file'
  if (single && (!dialect(requested) || (language && dialect(requested) !== language))) {
    throw new SearchFailure('unsupported', 'Select a TS, TSX, JS, JSX or Python source file matching the language.')
  }
  const python = dialect(requested) === 'py'
  const config = python ? /^(?:pyrightconfig\.json|pyproject\.toml)$/u : /^(?:package|(?:ts|js)config(?:\.[\w-]+)*)\.json$/u
  const roots = python ? ['pyrightconfig.json', 'pyproject.toml', '.git'] : ['tsconfig.json', 'jsconfig.json', '.git']
  let project = single ? dirname(requested) : requested
  if (semantic) {
    outer: while (project !== root) {
      for (const name of roots) if (await probe(resolve(project, name))) break outer
      project = dirname(project)
    }
  }
  const key = (path: string) => local(relative(project, path))
  const rules = ignore({ ignorecase: false })
  const decoder = new TextDecoder('utf-8', { fatal: true })
  // Track directory identities too: a replaced ancestor can redirect an open
  // even if the final component is restored before the provider returns.
  for (let dir = dirname(requested); requested !== root; dir = dirname(dir)) {
    if ((await probe(dir))?.type !== 'directory') deny()
    if (dir === root) break
  }
  async function read(path: string, maxBytes: number) {
    const target = await checked(path)
    const data = await fs.readBytes(target, signal, maxBytes)
    // Never decode, parse rules or hand bytes to a backend until both the
    // authorization target and provider's version still match the first probe.
    if ((await probe(path))?.type !== 'file' || (await checked(path)).targetKey !== target.targetKey) changed()
    return data
  }
  const settings: string[] = []
  if (semantic || !single) {
    const file = resolve(root, '.dshignore')
    if ((await probe(file))?.type === 'file') {
      const text = decoder.decode(await read(file, 16384))
      rules.add(parseRules(text))
      settings.push(text)
    }
  }
  const files = new Map<string, string>()
  let budget = 32 * 1024 * 1024
  function oversized(): never {
    throw new SearchFailure('too_large', 'Project limit reached. Narrow the path or use glob, grep and targeted read.')
  }
  async function load(path: string) {
    const stat = await probe(path)
    if (stat?.type !== 'file') changed()
    if (files.size >= 4096 || (stat.size ?? 0) > Math.min(budget, 2 * 1024 * 1024)) oversized()
    const data = await read(path, Math.min(budget, 2 * 1024 * 1024))
    budget -= data.length
    const text = decoder.decode(data)
    files.set(key(path), text)
    if (config.test(basename(path))) settings.push(key(path), text)
  }
  async function walk(dir: string): Promise<void> {
    if (versions.size > 16384) oversized()
    const entries = await fs.listDir(await checked(dir), signal)
    if (semantic && dir !== project && entries.some(row => row.name === '.git')) return
    for (const entry of entries) {
      signal.throwIfAborted()
      const name = entry.name
      if (name === 'node_modules' || GLOB_VCS_EXCLUDES.includes(name) || /[\\/\0]/u.test(name) || name === '.' || name === '..') continue
      const path = resolve(dir, name)
      const directory = entry.type === 'directory'
      if (rules.ignores(rel(path) + (directory ? '/' : '')) || fs.processPath(entry.target) !== path || !fs.contains(workspace, entry.target)) continue
      if (directory) {
        if ((await probe(path))?.type === 'directory') await walk(path)
        continue
      }
      if (entry.type !== 'file') continue
      const lang = dialect(name)
      const source = lang && (!language || language === lang) && (!semantic || python === (lang === 'py'))
      if (source || (semantic && config.test(name))) await load(path)
    }
  }
  if (single && !semantic) await load(requested)
  else {
    await probe(project)
    if (project === root || !rules.ignores(`${rel(project)}/`)) await walk(project)
    if (single && !files.has(key(requested))) {
      settings.push('explicit', key(requested))
      await load(requested)
    }
  }
  async function verify() {
    if ((await fs.resolve(cwd, { signal })).targetKey !== workspace.targetKey) changed()
    for (const path of versions.keys()) await probe(path)
  }
  await verify()
  return {
    files, python, path: key(requested), single, scope: rel(semantic ? project : requested) || '.',
    prefix: rel(project), identity: [workspace.targetKey, project, settings],
    verify,
  }
}
