/** Reuse tarballs only within the local driver's verified workspace and toolchain. */
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, matchesGlob } from 'node:path'

interface Member {
  readonly directory: string
  readonly manifest: Readonly<Record<string, unknown>>
}

function stagedFile(path: string): Buffer | undefined {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (!stat) return undefined
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) throw Error(`Unexpected archive path: ${path}`)
  return readFileSync(path)
}

function readIndex(path: string): Record<string, unknown> {
  const bytes = stagedFile(path)
  if (!bytes) return {}
  let parsed: unknown
  try { parsed = JSON.parse(bytes.toString('utf8')) }
  catch (error) {
    if (error instanceof SyntaxError) return {}
    throw error
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  return parsed as Record<string, unknown>
}

// The driver rules out changes to workspace manifests, pnpm configuration, licenses and tools.
// Cover a superset of the DSH files lists, including implicit root files and generated payloads.
function fingerprint(root: string, member: Member, filename: string): string | undefined {
  const { files, scripts, publishConfig, bundledDependencies, bundleDependencies, main, bin } = member.manifest
  if (!Array.isArray(files) || !files.length || files.some(p => typeof p !== 'string' || !/^!?[\w-][\w./*-]*$/u.test(p))
    || bundledDependencies || bundleDependencies || Object.keys(publishConfig ?? {}).some(key => key !== 'access')
    || Object.keys(scripts ?? {}).some(key => ['prepack', 'prepare', 'postpack'].includes(key))) return undefined
  const bins = typeof bin === 'string' ? [bin] : Object.values(bin ?? {})
  const patterns: string[] = [...files, ...bins]
  if (typeof main === 'string') patterns.push(main)
  const prefixes = patterns.map(pattern => pattern.replace(/^\.\//u, '').replace(/[^/]*\*.*$/u, ''))
  const hash = createHash('sha256').update(JSON.stringify([filename, member.directory]))
  function visit(relative: string): void {
    const path = join(root, member.directory, relative)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      if (relative === 'node_modules') return
      if (!prefixes.some(prefix => prefix.startsWith(relative) || relative.startsWith(prefix))) return
      for (const child of readdirSync(path).sort()) visit(join(relative, child))
      return
    }
    if (!stat.isFile() || stat.nlink !== 1) throw Error(`Unexpected package input: ${path}`)
    // Project references change compiler caches even when every published file is identical.
    if (/^lib\/(?:types\/)?tsconfig[^/]*\.tsbuildinfo$/u.test(relative)
      && !patterns.some(pattern => matchesGlob(relative, pattern) || matchesGlob(dirname(relative), pattern)
        || matchesGlob('lib', pattern))) return
    hash.update(JSON.stringify([relative, stat.mode, stat.size])).update(readFileSync(path))
  }
  visit('')
  return hash.digest('hex')
}

/**
 * Index each full or incremental unsigned Mac build in its new staging directory.
 * @param root - Engine checkout locked by the local driver.
 * @param destination - Absolute archive output directory.
 * @param env - Packaging environment carrying the prepared commit and optional reuse permission.
 * @param group - Public packing starts the index; the supervising private stage completes it.
 * @returns A per-run archive cache or undefined for ordinary desktop packaging.
 */
export function localArchives(root: string, destination: string, env: NodeJS.ProcessEnv, group: 'public' | 'private' = 'public') {
  if (env.DSH_DESKTOP_UNSIGNED !== '1' || !env.OLUMI_LOCAL_BUILD || env.OLUMI_LOCAL_BUILD !== env.DSH_DESKTOP_BUILD_COMMIT
    || destination !== join(root, `apps/desktop/.desktop-build/targets/mac-${process.arch}/packed/dsh`)) return undefined
  const target = dirname(dirname(destination))
  const path = join(target, 'olumi-archives.json')
  const index: Record<string, unknown> = group === 'public' ? { run: env.OLUMI_ARCHIVE_RUN } : readIndex(path)
  if (group === 'private') {
    // A skipped public command or stale output must never suppress either private pack.
    if (!env.OLUMI_ARCHIVE_RUN || index.run !== env.OLUMI_ARCHIVE_RUN) return undefined
    // Consume this run's public index; publish the complete one only after both private stages succeed.
    unlinkSync(path)
    delete index.run
  }
  const base = join(target, 'olumi-base')
  const previous = env.OLUMI_REUSE_DSH === '1' ? readIndex(join(base, 'index.json')) : {}
  const inputs = new Map<string, string | undefined>()
  let reused = 0
  return {
    restore(member: Member, filename: string): boolean {
      if (basename(filename) !== filename) throw Error(`Unexpected archive name: ${filename}`)
      const key = fingerprint(root, member, filename)
      inputs.set(filename, key)
      if (!key || !previous[key]) return false
      const bytes = stagedFile(join(base, 'archives', filename))
      if (!bytes || createHash('sha256').update(bytes).digest('hex') !== previous[key]) return false
      writeFileSync(join(destination, filename), bytes, { flag: 'wx' })
      reused++
      return true
    },
    restorePrivate(directory: 'apps/desktop-host' | 'packages/fs/olumi-search'): boolean {
      const manifest = JSON.parse(readFileSync(join(root, directory, 'package.json'), 'utf8')) as Record<string, unknown>
      if (manifest.private !== true || typeof manifest.name !== 'string' || !manifest.name.startsWith('@deepseek-ai/')
        || typeof manifest.version !== 'string') return false
      const filename = `${manifest.name.slice(1).replace('/', '-')}-${manifest.version}.tgz`
      return this.restore({ directory, manifest }, filename)
    },
    finish(): void {
      for (const [filename, key] of inputs) {
        if (!key) continue
        const bytes = stagedFile(join(destination, filename))
        if (!bytes) throw Error(`Missing packed archive: ${filename}`)
        index[key] = createHash('sha256').update(bytes).digest('hex')
      }
      writeFileSync(path, JSON.stringify(index), { flag: 'wx' })
      console.log(`desktop local pack: reused ${reused}, repacked ${inputs.size - reused} ${group} DSH archives`)
    },
  }
}
