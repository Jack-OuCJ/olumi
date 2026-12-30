/** Local target inspection shared by Session lookups and desktop handoffs. */
import { access, constants } from 'node:fs/promises'
import { extname, isAbsolute, join, resolve } from 'node:path'
import type { FileSystem, FsTarget } from '@deepseek-ai/dsh-fs'
import { macApplicationIcon, runNativeCommand } from '@deepseek-ai/dsh-native-command'
import { RemoteError } from '@deepseek-ai/dsh-typert-protocol'
import type { WorkspaceFileTarget, WorkspaceTargetLocation } from './types.ts'

function denied(path: string) {
  return new RemoteError('workspace-file/permission-denied', 'Local target is not accessible', { path })
}

async function header(fs: FileSystem, target: FsTarget, signal: AbortSignal, offset = 0) {
  return Buffer.from(await fs.readByteRange(target, { offset, length: 512 }, signal))
}

// Refuse native code independently of filename, executable bits and desktop associations.
function binaryKind(data: Buffer) {
  if (data.length < 4) return undefined
  const magic = data.readUInt32BE()
  switch (magic) {
    case 0xfeedface: case 0xfeedfacf: case 0xcefaedfe: case 0xcffaedfe: {
      // MH_OBJECT and MH_DYLIB contain native code but are not programs.
      if (data.length < 16) return 'mach'
      const type = magic === 0xfeedface || magic === 0xfeedfacf ? data.readUInt32BE(12) : data.readUInt32LE(12)
      return type === 1 || type === 6 ? 'object' : 'mach'
    }
    case 0xcafebabe:
      // Java class files share FAT_MAGIC, followed by minor and major versions instead of a slice count.
      if (data.length >= 10 && data.readUInt16BE(6) >= 45 && data.readUInt16BE(8) > 0) return undefined
      return 'universal'
    case 0xcafebabf: case 0xbebafeca: case 0xbfbafeca: return 'universal'
    case 0x7f454c46: {
      if (data.length < 18) return 'elf'
      const type = data[5] === 1 ? data.readUInt16LE(16) : data.readUInt16BE(16)
      return type === 1 ? 'elf-object' : 'elf'
    }
    // An MZ prefix alone is also valid plain text. PE headers contain NULs even before the NT signature.
    default: return data.readUInt16BE() === 0x4d5a && data.includes(0) ? 'pe' : undefined
  }
}

/** A universal binary is safe to treat as data only if every slice is a Mach-O object or library. */
async function nativeProgram(fs: FileSystem, target: FsTarget, data: Buffer, size: number, signal: AbortSignal) {
  const kind = binaryKind(data)
  if (kind === 'object' || kind === 'elf-object') return undefined
  if (kind !== 'universal') return kind
  if (data.length < 8) return 'mach'
  const little = data[0] !== 0xca
  const wide = (little ? data[0] : data[3]) === 0xbf
  const width = wide ? 32 : 20
  const count = little ? data.readUInt32LE(4) : data.readUInt32BE(4)
  const end = 8 + count * width
  // Limit both the table and the number of reads to what fits in the initial header.
  if (!count || end > data.length) return 'mach'
  const field = (at: number) => wide
    ? Number(little ? data.readBigUInt64LE(at) : data.readBigUInt64BE(at))
    : little ? data.readUInt32LE(at) : data.readUInt32BE(at)
  for (let at = 8; at < end; at += width) {
    const start = field(at + 8)
    const length = field(at + (wide ? 16 : 12))
    if (start < end || length < 28 || start + length > size) return 'mach'
    if (binaryKind(await header(fs, target, signal, start)) !== 'object') return 'mach'
  }
  return undefined
}

/** Check the XAR table bounds or UDIF trailer, never mount or expand an archive. */
async function medium(fs: FileSystem, target: FsTarget, extension: string, data: Buffer, size: number, signal: AbortSignal) {
  if (process.platform !== 'darwin' || data.toString('latin1', 0, 2) === '#!') return undefined
  if (extension === '.pkg' && data.length >= 28 && data.toString('latin1', 0, 4) === 'xar!') {
    const headerSize = data.readUInt16BE(4)
    const tocSize = Number(data.readBigUInt64BE(8))
    if (headerSize >= 28 && data.readUInt16BE(6) === 1 && tocSize > 0 && data.readBigUInt64BE(16) > 0n
      && headerSize + tocSize <= size) return 'installer'
  }
  if (extension === '.dmg' && size > 512) {
    const trailer = await header(fs, target, signal, size - 512)
    if (trailer.length !== 512 || trailer.toString('latin1', 0, 4) !== 'koly'
      || trailer.readUInt32BE(4) !== 4 || trailer.readUInt32BE(8) !== 512) return undefined
    const plistEnd = trailer.readBigUInt64BE(216) + trailer.readBigUInt64BE(224)
    if (trailer.readBigUInt64BE(224) > 0n && Number(plistEnd) <= size - 512) return 'diskImage'
  }
  return undefined
}

async function verifiedEntry(fs: FileSystem, path: string, signal: AbortSignal, previewRoots?: readonly string[]) {
  signal.throwIfAborted()
  if (!isAbsolute(path) || /^[/\\]{2}/u.test(path)) throw denied(path)
  const host = resolve(path)
  const mapped = fs.processPathFromHostPath(host)
  if (mapped === undefined && !previewRoots) throw new RemoteError('gateway/bad-request', 'Path has no verified Host path', {})
  // Resolve the original spelling first: a link followed by '..' can lead somewhere other than resolve(path).
  const target = await fs.resolve(path, { signal })
  const absolutePath = fs.processPath(target)
  // macOS exposes these system-owned aliases even in os.tmpdir(). No other link may change the target.
  const expected = process.platform === 'darwin' && /^\/(?:var|tmp|etc)\//u.test(host) ? `/private${host}` : host
  const direct = mapped !== undefined && absolutePath === expected
    && (mapped === path || fs.processPath(await fs.resolve(mapped, { signal })) === absolutePath)
  if (!direct) {
    if (!previewRoots) throw denied(path)
    const roots = await Promise.all(previewRoots.map(root => fs.resolve(root, { signal })))
    if (!roots.some(root => fs.contains(root, target))) throw denied(path)
  }
  const entry = await fs.lstat(path, undefined, signal)
  if (entry === undefined) throw new RemoteError('workspace-file/not-found', 'Local target not found', { path })
  if (entry.type !== 'file' && entry.type !== 'directory') throw denied(path)
  if (direct) await access(absolutePath, entry.type === 'directory' ? constants.R_OK | constants.X_OK : constants.R_OK)
  signal.throwIfAborted()
  return { absolutePath, target, entry, direct }
}

type Entry = Awaited<ReturnType<typeof verifiedEntry>>

/** A metadata query can span multiple native commands. Reject replacements before publishing its result. */
async function unchanged(fs: FileSystem, { absolutePath, entry }: Entry, signal: AbortSignal) {
  const target = await fs.resolve(absolutePath, { signal })
  if (fs.processPath(target) !== absolutePath || (await fs.stat(target, signal))?.version !== entry.version) {
    throw denied(absolutePath)
  }
  signal.throwIfAborted()
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 255 && value.trim() ? value.trim() : undefined
}

function resource(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 255 && value !== '.' && value !== '..'
    && !value.includes('/') && !value.includes('\0')
}

async function machExecutable(path: string, signal: AbortSignal) {
  const { stdout } = await runNativeCommand('/usr/bin/file', ['-b', path], signal, 'hidden')
  const description = stdout.split('\n', 1)[0] ?? ''
  if (!description.startsWith('Mach-O') || !description.includes('executable')) return undefined
  return [...new Set(description.match(/\b(?:arm64e?|x86_64h?|i386|armv\d+)\b/gu))].join(' / ')
}

async function bundleIcon(fs: FileSystem, contents: string, value: unknown, signal: AbortSignal) {
  if (!resource(value)) return undefined
  const filename = value.endsWith('.icns') ? value : `${value}.icns`
  const icon = await verifiedEntry(fs, join(contents, 'Resources', filename), signal)
  if (icon.entry.type !== 'file' || icon.entry.size === undefined || icon.entry.size > 8 * 1024 * 1024) return undefined
  const image = await macApplicationIcon(icon.absolutePath, signal)
  await unchanged(fs, icon, signal)
  return image
}

async function application(
  fs: FileSystem, absolutePath: string, reveal: boolean, details: boolean, signal: AbortSignal,
): Promise<WorkspaceFileTarget> {
  const base = { absolutePath, reveal, kind: 'application', open: 'none' } as const
  const contents = join(absolutePath, 'Contents')
  try {
    const plist = await verifiedEntry(fs, join(contents, 'Info.plist'), signal)
    if (plist.entry.type !== 'file' || plist.entry.size === undefined || plist.entry.size > 1024 * 1024) return base
    const { stdout } = await runNativeCommand('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist.absolutePath], signal, 'hidden')
    const info: unknown = JSON.parse(stdout)
    if (typeof info !== 'object' || info === null || !('CFBundlePackageType' in info) || info.CFBundlePackageType !== 'APPL'
      || !('CFBundleExecutable' in info) || !resource(info.CFBundleExecutable)) return base
    const binary = await verifiedEntry(fs, join(contents, 'MacOS', info.CFBundleExecutable), signal)
    if (binary.entry.type !== 'file') return base
    const data = await header(fs, binary.target, signal)
    if (await nativeProgram(fs, binary.target, data, binary.entry.size ?? 0, signal) !== 'mach') return base
    await access(binary.absolutePath, constants.X_OK)
    const architecture = await machExecutable(binary.absolutePath, signal)
    if (architecture === undefined) return base
    await unchanged(fs, plist, signal)
    await unchanged(fs, binary, signal)
    const open = reveal ? 'launch' : 'none'
    if (!details) return { ...base, open }
    const name = label('CFBundleDisplayName' in info && info.CFBundleDisplayName) ?? label('CFBundleName' in info && info.CFBundleName)
    const version = label('CFBundleShortVersionString' in info && info.CFBundleShortVersionString) ?? label('CFBundleVersion' in info && info.CFBundleVersion)
    const icon = await bundleIcon(fs, contents, 'CFBundleIconFile' in info && info.CFBundleIconFile, signal)
      .catch(() => { signal.throwIfAborted(); return undefined })
    return { ...base, open, ...architecture && { architecture }, ...name && { name }, ...version && { version }, ...icon && { icon } }
  } catch (_invalidBundle) {
    // Missing or inaccessible launch metadata must not turn the package into a browsable directory.
    signal.throwIfAborted()
    return base
  }
}

/**
 * Inspect a mapped local path without opening it on the desktop.
 * @param fs - composed local filesystem.
 * @param location - absolute path and metadata request.
 * @param reveal - desktop handoff availability.
 * @param signal - cancellation for filesystem and metadata probes.
 * @param previewRoots - Session roots allowing provider-only previews, never desktop handoffs.
 * @returns the current target kind and supported actions.
 */
export async function inspectTarget(
  fs: FileSystem, location: WorkspaceTargetLocation, reveal: boolean, signal: AbortSignal, previewRoots?: readonly string[],
): Promise<WorkspaceFileTarget> {
  const { path } = location
  try {
    const observed = await verifiedEntry(fs, path, signal, previewRoots)
    const { absolutePath, entry, target } = observed
    const extension = extname(absolutePath).toLowerCase()
    if (!observed.direct) {
      let kind: WorkspaceFileTarget['kind'] = 'directory'
      if (entry.type === 'file') {
        const data = await header(fs, target, signal)
        kind = await nativeProgram(fs, target, data, entry.size ?? 0, signal) ? 'executable' : 'file'
      } else if (extension === '.app' && process.platform === 'darwin') kind = 'application'
      await unchanged(fs, observed, signal)
      return { absolutePath: path, kind, open: 'none', reveal: false, ...entry.size !== undefined && { bytes: entry.size } }
    }
    if (entry.type === 'directory' && process.platform === 'darwin' && extension === '.app') {
      const app = await application(fs, absolutePath, reveal, location.details === true, signal)
      await unchanged(fs, observed, signal)
      return app
    }
    if (entry.type === 'directory') {
      await unchanged(fs, observed, signal)
      return { absolutePath, reveal, kind: 'directory', open: 'none' }
    }
    const base = { absolutePath, reveal, ...entry.size === undefined ? {} : { bytes: entry.size } }
    const data = await header(fs, target, signal)
    const binary = await nativeProgram(fs, target, data, entry.size ?? 0, signal)
    if (binary) {
      let architecture: string | undefined
      if (binary === 'mach' && process.platform === 'darwin' && location.details) {
        architecture = await machExecutable(absolutePath, signal).catch(() => { signal.throwIfAborted(); return undefined })
      }
      await unchanged(fs, observed, signal)
      return { ...base, kind: 'executable', open: 'none', ...architecture && { architecture } }
    }
    if (extension === '.dmg' || extension === '.pkg') {
      const kind = await medium(fs, target, extension, data, entry.size ?? 0, signal)
      await unchanged(fs, observed, signal)
      if (!kind) return { ...base, kind: 'file', open: 'none' }
      return { ...base, kind, open: reveal ? 'system' : 'none' }
    }
    await unchanged(fs, observed, signal)
    const active = /^\.(?:app|command|terminal|workflow|exe|com|bat|cmd|lnk|url|desktop|scr|msi|pif|hta)$/u.test(extension)
    return { ...base, kind: 'file', open: reveal && !active ? 'association' : 'none' }
  } catch (error: unknown) {
    if (signal.aborted) throw new RemoteError('gateway/cancelled', 'Target inspection was aborted', {})
    if (error instanceof RemoteError) throw error
    if (typeof error === 'object' && error !== null && 'code' in error) {
      if (error.code === 'FS_PERMISSION_DENIED' || error.code === 'EACCES' || error.code === 'EPERM') throw denied(path)
      if (error.code === 'FS_NOT_FOUND' || error.code === 'ENOENT' || error.code === 'ENOTDIR') {
        throw new RemoteError('workspace-file/not-found', 'Local target not found', { path })
      }
    }
    throw new RemoteError('gateway/internal', 'Local target inspection failed', {}, { cause: error })
  }
}
