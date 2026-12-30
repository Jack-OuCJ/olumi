/** Read pnpm 11.28.5 registry entries without sharing writable state or local tarball records. */
import { createHash } from 'node:crypto'
import { constants, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { load } from 'js-yaml'
import { Packr } from 'msgpackr'
import { runtimePath } from '../src/runtime-tree.ts'

interface StoreFile { digest: string; mode: number; size: number }
interface StoreEntry {
  manifest: { name: string; version: string }
  requiresBuild: boolean
  algo: string
  files: Map<string, StoreFile>
}

const codec = new Packr({ useRecords: true, moreTypes: true })

function seedFile(source: string, target: string, file: StoreFile, id?: string): boolean {
  const { digest, mode, size } = file
  if (typeof digest !== 'string' || !/^[a-f0-9]{128}$/.test(digest) || !Number.isInteger(mode)) return false
  const executable = mode & 0o111
  const path = join('files', digest.slice(0, 2), digest.slice(2) + (executable ? '-exec' : ''))
  const dest = join(target, path)
  const existing = lstatSync(dest, { throwIfNoEntry: false })
  const input = existing ? dest : join(source, path)
  const stat = existing ?? lstatSync(input, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size !== size || realpathSync.native(input) !== input) return false
  const bytes = readFileSync(input)
  if (createHash('sha512').update(bytes).digest('hex') !== digest) return false
  if (id) {
    const pkg = JSON.parse(bytes.toString('utf8'))
    if (`${pkg.name}@${pkg.version}` !== id) return false
  }
  if (!existing) {
    const dir = dirname(dest)
    if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir)
    if (realpathSync.native(dir) !== dir) throw Error('Redirected desktop store shard')
    writeFileSync(dest, bytes, { flag: 'wx', mode: executable ? 0o755 : 0o644 })
  }
  return true
}

/**
 * Seed the private index created by the lockfile pass. pnpm still runs a frozen,
 * integrity-checked install and downloads missing entries normally.
 * @param shared Root selected and checked by the workspace installer.
 * @param local Independent store owned by this packaging run.
 * @param lockfile Verified desktop lock, not the workspace lock.
 * @returns Number of newly seeded registry entries, not pnpm's reuse count.
 */
export function seedRegistryStore(shared: string, local: string, lockfile: string): number {
  const source = join(shared, 'v11')
  const target = join(local, 'v11')
  const from = join(source, 'index.db')
  const to = join(target, 'index.db')
  let count = 0
  const scratch = mkdtempSync(join(tmpdir(), 'olumi-registry-'))
  let reader: DatabaseSync | undefined
  let writer: DatabaseSync | undefined
  try {
    if (source === target || realpathSync(from) !== from || realpathSync(to) !== to ||
      !lstatSync(from).isFile() || !lstatSync(to).isFile() || lstatSync(to).nlink !== 1) return 0
    // Open only a private snapshot: even a read-only SQLite connection may
    // create sidecars. Skip a busy store instead of copying its journal.
    if (lstatSync(`${from}-wal`, { throwIfNoEntry: false })) return 0
    const snapshot = join(scratch, 'index.db')
    copyFileSync(from, snapshot, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL)
    if (lstatSync(`${from}-wal`, { throwIfNoEntry: false })) return 0
    reader = new DatabaseSync(snapshot, { readOnly: true })
    writer = new DatabaseSync(to)
    const get = reader.prepare('SELECT data FROM package_index WHERE key = ?')
    const insert = writer.prepare('INSERT OR IGNORE INTO package_index (key, data) VALUES (?, ?)')
    const lock = load(lockfile) as { packages: Record<string, { resolution: { integrity?: string; tarball?: string } }> }
    writer.exec('BEGIN')
    for (const [id, { resolution }] of Object.entries(lock.packages)) {
      const { integrity, tarball } = resolution
      if (tarball !== undefined || !integrity || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity) ||
        !/^(?:@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+[\w.+-]*$/.test(id)) continue
      const key = `${integrity}\t${id}`
      const data = get.get(key)?.data
      if (!(data instanceof Uint8Array)) continue
      const { manifest, requiresBuild, algo, files } = codec.unpack(data) as StoreEntry
      if (algo !== 'sha512' || `${manifest.name}@${manifest.version}` !== id || typeof requiresBuild !== 'boolean'
        || !(files instanceof Map) || !files.has('package.json')) continue
      if (![...files].every(([name, file]) => {
        runtimePath(target, name)
        return seedFile(source, target, file, name === 'package.json' ? id : undefined)
      })) continue
      // Never carry machine-specific builds, aliases or local package metadata.
      count += Number(insert.run(key, codec.pack({ requiresBuild, manifest, algo, files })).changes)
    }
    writer.exec('COMMIT')
    return count
  } catch {
    console.warn('desktop runtime: cannot seed registry cache; continuing with private store')
    return 0
  } finally {
    writer?.close()
    reader?.close()
    rmSync(scratch, { recursive: true, force: true })
  }
}
