/// <reference lib="esnext.disposable" preserve="true" />
/** Local arguments for the two commands built by dsh-tool-fs-search. */
import { closeSync, constants, fstatSync, lstatSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join, posix, relative, resolve, sep } from 'node:path'
import ignore from 'ignore'

// Keep the original root, so rg still owns symlinks, path spelling and mtime ordering.
function simpleParts(pattern: string): string[] {
  const parts = pattern.split('/')
  if (parts.length < 2 || parts.some(part => !/^[\w.*-]+$/u.test(part) || part === '.' || part === '..')) return []
  return parts
}

function prune(parts: string[]): string[] {
  if (!parts.length) return []
  const recursive = parts.findIndex(part => part.includes('**'))
  const extra: string[] = []
  if (recursive < 0) extra.push(`--max-depth=${parts.length}`)
  let prefix = ''
  // A pair excludes every sibling directory then admits exactly the matching ones.
  // rg's leading slash anchors the first segment, its trailing slash means directories only.
  for (const part of parts.slice(0, -1)) {
    if (part.includes('**')) break
    if (part !== '*') extra.push(`--glob=!${prefix}/*/`, `--glob=${prefix}/${part}/`)
    prefix += `/${part}`
    if (prefix.length > 4096 || extra.length > 64) return []
  }
  return extra.join('\0').length <= 8192 ? extra : []
}

// spawn is synchronous. Bound both the read and the expanded argument vector, and never
// open a pipe or follow a workspace-provided link to a different set of rules.
function readRules(cwd: string): string[] {
  const file = join(cwd, '.dshignore')
  const info = lstatSync(file, { throwIfNoEntry: false })
  if (!info?.isFile()) return []
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    if (!fstatSync(fd).isFile()) return []
    const bytes = Buffer.alloc(16 * 1024 + 1)
    let size = 0
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null)
      if (!n) break
      size += n
    }
    if (size === bytes.length) throw new Error('.dshignore exceeds 16 KiB')
    return parseRules(bytes.toString('utf8', 0, size))
  } finally {
    closeSync(fd)
  }
}

/** Normalize the workspace ignore file for both discovery paths.
 * @param text - bounded UTF-8 rule text.
 * @returns ordered patterns, including negations.
 */
export function parseRules(text: string): string[] {
  return text.split(/\r?\n/u).map(line => line.trimEnd())
    .filter(line => line && !line.startsWith('#') && line !== '!' && line !== '/')
}

// Intersect a single filename or directory name. Only emit a pattern that is a
// subset of both inputs. Unsupported wildcard intersections stay excluded.
function intersectName(filter: string, name: string): string | undefined {
  if (filter === '*' || filter === name) return name
  if (name === '*') return filter
  const meta = /[\\*?[\]{}]/u
  // Prefix both operands so Node treats dotfiles like rg's --hidden search.
  if (!meta.test(name) && !/[\\?[\]{}]/u.test(filter) && posix.matchesGlob(`x${name}`, `x${filter}`)) return name
  if (!meta.test(filter) && !/[\\?[\]{}]/u.test(name) && posix.matchesGlob(`x${filter}`, `x${name}`)) return filter
  if (/^\*\.[\w.-]+$/u.test(filter) && name.endsWith(filter.slice(1)) && !/[\\?[\]{}]/u.test(name)) return name
  if (/^\*\.[\w.-]+$/u.test(name) && filter.endsWith(name.slice(1))) return filter
  if (!meta.test(name) && /^\*\.\{[\w.,-]+\}$/u.test(filter)
    && filter.slice(3, -1).split(',').some(ext => name.endsWith(`.${ext}`))) return name
}

// A slashless name is recursive; a leading slash means exactly the opposite.
// Normalize both the query and exceptions before comparing path components.
function segments(pattern: string): string[] {
  if (pattern === '**') return ['**', '*']
  if (!pattern.includes('/')) return ['**', pattern]
  const parts = pattern.replace(/^\//u, '').split('/')
  if (parts.at(-1) === '**') parts.push('*')
  return parts
}

// Positive --glob overrides are a union. Emit only the intersection: each **
// consumes zero components or one component from the other side. Bound complex
// cases independently of the final argv budget; never broaden on fallback.
function intersections(left: string[], right: string[]): string[] {
  if (left.length + right.length > 128) return []
  let budget = 512
  const matches = new Set<string>()
  function visit(i: number, j: number, prefix: string): void {
    if (--budget < 0) return
    const a = left[i]
    const b = right[j]
    if (a === undefined || b === undefined) {
      if (a === b) matches.add(prefix)
    } else if (a === '**' && b === '**') {
      visit(i + 1, j, `${prefix}/**`)
      visit(i, j + 1, `${prefix}/**`)
    } else if (a === '**') {
      visit(i + 1, j, prefix)
      visit(i, j + 1, `${prefix}/${b}`)
    } else if (b === '**') {
      visit(i, j + 1, prefix)
      visit(i + 1, j, `${prefix}/${a}`)
    } else {
      const part = intersectName(a, b)
      if (part !== undefined) visit(i + 1, j + 1, `${prefix}/${part}`)
    }
  }
  visit(0, 0, '')
  return [...matches]
}

// Never let !other/ undo root pruning for outputs/olumi*/**/*.
function directoryExceptions(rule: string, parts: string[]): string[] {
  if (!parts.length) return [rule]
  const dirs = segments(rule.slice(0, -1))
  const result: string[] = []
  const prefix: string[] = []
  for (const part of parts.slice(0, -1)) {
    prefix.push(part)
    if (part === '**') prefix.push('*')
    for (const path of intersections(prefix, dirs)) result.push(`${path}/`)
    if (part === '**') break
  }
  return result
}

interface Selection {
  query: string | undefined
  target: string | undefined
  parts: string[]
}

function restorePatterns(rule: string, selection: Selection): string[] {
  const { query, parts } = selection
  if (!query || query.startsWith('!')) return [rule]
  if (rule.endsWith('/')) return directoryExceptions(rule, parts)
  if (query.endsWith('/') || query.startsWith('#')) return []
  const matches = intersections(segments(query), segments(rule))
  if (rule.endsWith('/**')) matches.push(...directoryExceptions(`${rule}/`, parts))
  return matches
}

function ignoreArgs(cwd: string, selection: Selection, resources: DisposableStack): string[] {
  const rules = readRules(cwd)
  if (!rules.length) return []
  const { query, target } = selection
  // rg skips ignore checks for a supplied root and every ancestor. Test just that
  // path, not the tree. Explicit files retain rg's direct-file precedence.
  if (target) {
    const path = relative(cwd, resolve(cwd, target)).split(sep).join('/')
    if (ignore.isPathValid(path) && ignore({ ignorecase: false }).add(rules).ignores(`${path}/`)) return ['--glob=!**']
  }
  // Without a positive query, restoring even one file with --glob turns the
  // whole search into an allowlist. Let rg read the same bounded snapshot instead.
  const useFile = (!query || query.startsWith('!')) && rules.some(rule => rule.startsWith('!'))
  let root = ''
  if (target && isAbsolute(target)) root = cwd.split(sep).join('/').replace(/[\\*?[\]{}]/gu, '\\$&') + '/'
  const result: string[] = []
  let bytes = 0
  for (const line of rules) {
    const restore = line.startsWith('!')
    // Rebase path rules before intersection, including **/ paths: recursive
    // components may consume workspace descendants but never its ancestors.
    let rule = restore ? line.slice(1) : line
    if (root && rule.replace(/\/$/u, '').includes('/')) rule = `/${root}${rule.replace(/^\//u, '')}`
    const patterns = restore ? restorePatterns(rule, selection) : [rule]
    for (const pattern of patterns) {
      // Git negates exclusions; rg --glob negates inclusions.
      let arg = restore ? `!${pattern}` : pattern
      if (!useFile) arg = restore ? `--glob=${pattern}` : `--glob=!${pattern}`
      result.push(arg)
      bytes += Buffer.byteLength(arg) + 1
      if (bytes > 32 * 1024) throw new Error('Expanded .dshignore exceeds 32 KiB')
    }
  }
  if (!useFile) return result
  const dir = mkdtempSync(join(tmpdir(), 'olumi-search-'))
  resources.defer(() => { rmSync(dir, { recursive: true, force: true }) })
  const file = join(dir, 'rules')
  writeFileSync(file, result.join('\n'), { flag: 'wx', mode: 0o600 })
  return [`--ignore-file=${file}`]
}

/**
 * @param argv - Packaged executable, --no-config and original search arguments.
 * @param cwd - Local workspace used by the original tool.
 * @param resources - Retains any private rule snapshot until rg exits.
 * @returns Arguments for the same provider, without rewriting explicit targets.
 */
export function searchArguments(argv: readonly string[], cwd: string, resources: DisposableStack): readonly string[] {
  if (argv[1] !== '--no-config') return argv
  const files = argv[2] === '--files'
  const end = argv.indexOf('--')
  const target = end < 0 ? undefined : argv[end + 1]
  // The original builder sometimes places its own pruning pair before the query.
  // Keep its later VCS exclusions last, even after a user exception.
  let insert: number
  if (files) insert = argv.indexOf('--sort=modified')
  else if (argv[2] === '--json') insert = end < 0 ? argv.length : end
  else return argv
  if (insert < 4) return argv
  const glob = argv[insert - 1]
  const query = glob?.startsWith('--glob=') ? glob.slice(7) : undefined
  let parts: string[] = []
  if (files && query && !target) parts = simpleParts(query)
  const extra = prune(parts)
  const rules = ignoreArgs(cwd, { query, target, parts: extra.length ? parts : [] }, resources)
  if (!extra.length && !rules.length) return argv
  return [...argv.slice(0, 3), ...extra, ...argv.slice(3, insert), ...rules, ...argv.slice(insert)]
}
