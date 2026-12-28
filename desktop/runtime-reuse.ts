/** Refresh a disposable copy of the previous unsigned macOS production runtime. */
import { createHash } from 'node:crypto'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { extract } from 'tar'
import { packedManifest } from '../../../scripts/release/tarball.ts'
import { DESKTOP_PACKAGES_DIR, verifyDesktopCorePackageSet } from '../src/core-package-set.ts'
import type { DesktopRelease } from '../src/release.ts'
import { DESKTOP_RUNTIME_FILE, readDesktopRuntime, runtimePath, writeDesktopRuntime } from '../src/runtime-tree.ts'
import type { DesktopTargetBuildPaths } from './desktop-build-paths.mjs'
import { prepareRuntimeManifests } from './prepare-runtime-manifests.ts'
import { desktopRuntimeFileExclusion } from './runtime-file-policy.ts'

type Target = { platform: NodeJS.Platform; arch: string }

function needsInstall(path: string): boolean {
  return /^(?:node_modules|native)(?:\/|$)|(?:^|\/)binding\.gyp$|\.(?:node|dylib)$/iu.test(path)
}

// pnpm enables all execute bits on bin targets even with a restrictive umask.
function prepareBins(root: string, bin: unknown): boolean {
  if (bin === undefined) return true
  const entries: unknown[] = bin && typeof bin === 'object' ? Object.values(bin) : [bin]
  for (const entry of entries) {
    if (typeof entry !== 'string') return false
    const path = runtimePath(root, entry.replace(/^\.\//u, ''))
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat?.isFile() || /^#![^\n]+\r\n/u.test(readFileSync(path, 'utf8'))) return false
    chmodSync(path, (stat.mode & 0o777) | 0o111)
  }
  return true
}

function checkedCopy(base: string): boolean {
  const runtime = join(base, 'dsh')
  const modules = join(runtime, 'node_modules')
  for (const dir of [base, join(base, 'archives'), runtime, modules, join(modules, '@deepseek-ai')]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    if (!stat) return false
    if (!stat.isDirectory()) throw new Error(`desktop runtime: unsafe staging directory ${dir}`)
  }
  const descriptor = lstatSync(join(runtime, DESKTOP_RUNTIME_FILE), { throwIfNoEntry: false })
  if (!descriptor) return false
  if (!descriptor.isFile() || descriptor.nlink !== 1) throw new Error('desktop runtime: unsafe descriptor')
  return true
}

function unpack(file: string, cwd: string, name: string, target: Target): boolean {
  mkdirSync(cwd, { recursive: true })
  let compatible = true
  extract({ file, cwd, sync: true, strict: true, strip: 1, filter(path, entry) {
    if (!path.startsWith('package/') || !('type' in entry) || !['File', 'Directory'].includes(entry.type)) {
      throw new Error(`desktop runtime: invalid archive member ${path}`)
    }
    if (path === 'package/') return false
    const relative = path.slice('package/'.length).replace(/\/$/u, '')
    runtimePath(cwd, relative)
    if (needsInstall(relative)) compatible = false
    return desktopRuntimeFileExclusion(`${name}/${relative}`, target, `${target.platform}-${target.arch}`) === undefined
  } })
  return compatible
}

/**
 * @param paths Target paths with an independently copied, receipt-verified olumi-base.
 * @param release Build identity to seal into the descriptor.
 * @param target Local unsigned macOS target.
 * @returns False when the full pnpm installation is required. Unsafe input or I/O failure throws.
 */
export async function reuseDshRuntime(paths: DesktopTargetBuildPaths, release: DesktopRelease, target: Target): Promise<boolean> {
  const base = join(paths.root, 'olumi-base')
  const runtime = join(base, 'dsh')
  if (!checkedCopy(base)) return false
  const previous = readDesktopRuntime(runtime)
  const { packages } = verifyDesktopCorePackageSet(paths.packageSet, release.version)
  const installedVersions = new Map(previous.sharedPackages.map(entry => [entry.name, entry.version]))
  if (previous.schemaVersion !== 1 || previous.platform !== target.platform || previous.arch !== target.arch
    || !isDeepStrictEqual(previous.release, release) || installedVersions.size !== packages.length
    || packages.some(entry => installedVersions.get(entry.name) !== entry.version)) return false
  const stage = mkdtempSync(join(base, 'updates-'))
  const changed: string[] = []
  for (const { name, file, version, integrity } of packages) {
    const dsh = /^@deepseek-ai\/dsh(?:-|$)/u.test(name)
    const vendor = name === '@deepseek-ai/node-addon-system' ? paths.packedLandlock : paths.packedVendor
    const old = join(dsh ? join(base, 'archives') : vendor, file)
    const archive = lstatSync(old, { throwIfNoEntry: false })
    if (!archive) return false
    if (!archive.isFile()) throw new Error(`desktop runtime: unsafe archive ${file}`)
    if (`sha512-${createHash('sha512').update(readFileSync(old)).digest('base64')}` === integrity) continue
    if (!dsh) return false
    const prefix = `node_modules/${name}/`
    if (previous.files.some(({ path }) => path.includes(`/${prefix}`)
      || (path.startsWith(prefix) && needsInstall(path.slice(prefix.length))))) return false
    const next = join(stage, 'node_modules', name)
    if (!unpack(join(paths.packageSet, DESKTOP_PACKAGES_DIR, file), next, name, target)) return false
    // Compare published manifests, not the installed copy stripped by electron-builder.
    const manifest = packedManifest(old)
    const scripts = manifest.scripts
    if (scripts && typeof scripts === 'object' && ['preinstall', 'install', 'postinstall'].some(key => key in scripts)) return false
    if (manifest.name !== name || manifest.version !== version
      || !isDeepStrictEqual(manifest, JSON.parse(readFileSync(join(next, 'package.json'), 'utf8')))) return false
    if (!prepareBins(next, manifest.bin)) return false
    changed.push(name)
  }
  if (changed.length) await prepareRuntimeManifests(stage)
  if (!checkedCopy(base)) return false
  for (const name of changed) {
    const installed = join(runtime, 'node_modules', name)
    if (!lstatSync(installed).isDirectory()) throw new Error(`desktop runtime: unsafe installed package ${name}`)
    renameSync(installed, join(stage, name.replace('/', '-')))
    renameSync(join(stage, 'node_modules', name), installed)
  }
  writeDesktopRuntime(runtime, release, packages.map(entry => entry.name), target)
  renameSync(runtime, paths.dsh)
  console.log(`reuse: dsh runtime; refreshed ${changed.length}/${packages.length} packages: ${changed.join(', ')}`)
  return true
}
