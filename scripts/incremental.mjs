import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { checkOutput, checkWorkspace, digest, isMac, macTarget, packageCache, trace } from './artifacts.mjs'
import { engine, git, root } from './engine.mjs'

const cache = join(engine, packageCache)
const primary = join(macTarget, 'runtime/primary-runtime')
// Only pnpm's content-addressed files and registry index. In particular, never
// restore project links or file+*.tgz records keyed by a local package's old name.
function reusable(base) {
  const paths = [primary, join(macTarget, 'packed/vendor'), join(macTarget, 'packed/landlock')]
  const store = join(base, 'pnpm-store')
  if (!lstatSync(store, { throwIfNoEntry: false })) return paths
  if (realpathSync(store) !== store) throw Error('Redirected package store')
  for (const dir of readdirSync(store).sort()) {
    if (!/^v\d+$/.test(dir)) continue
    const path = join(store, dir)
    if (!lstatSync(path).isDirectory()) throw Error('Invalid package store')
    if (lstatSync(join(path, 'index.db'), { throwIfNoEntry: false })) {
      paths.push(join('pnpm-store', dir, 'files'), join('pnpm-store', dir, 'index.db'))
    }
  }
  return paths
}

// The runtime downloader verifies these content-addressed files against its own lock again.
export function seedRuntimeDownloads(previous) {
  if (!previous) return
  const source = join(previous, 'downloads')
  if (!lstatSync(source, { throwIfNoEntry: false })) return
  if (realpathSync(source) !== source) throw Error('Redirected runtime downloads')
  const target = join(cache, 'downloads')
  mkdirSync(target, { recursive: true })
  for (const file of readdirSync(source)) {
    if (!/^[a-f0-9]{64}$/.test(file)) continue
    const path = join(source, file)
    const stat = lstatSync(path)
    if (stat.isFile() && stat.nlink === 1 && createHash('sha256').update(readFileSync(path)).digest('hex') === file) {
      copyFileSync(path, join(target, file), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    }
  }
}

// Never follow links from an old application. Only the two relative Python aliases
// created by the primary-runtime builder may accompany their real interpreter.
function packageDigest(base) {
  const hash = createHash('sha256')
  function pythonAlias(path) {
    if (dirname(path) !== join(base, primary, 'dependencies/python/bin') || !/\/python3?$/.test(path)) return false
    const link = readlinkSync(path)
    return /^python3\.\d+$/.test(link) && lstatSync(join(dirname(path), link)).isFile()
  }
  for (const name of reusable(base)) {
    const parent = dirname(join(base, name))
    if (realpathSync(parent) !== parent) throw Error(`Redirected package input: ${name}`)
    checkOutput(join(base, name), hash, base, pythonAlias)
  }
  return hash.digest('hex')
}

export function restorePackages(previous, expected) {
  if (!previous || !expected) return false
  try {
    if (packageDigest(previous) !== expected) return false
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
  for (const name of reusable(previous)) {
    cpSync(join(previous, name), join(cache, name), {
      recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true, mode: constants.COPYFILE_FICLONE,
    })
  }
  if (packageDigest(cache) !== expected) throw Error('Package inputs changed while copying')
  console.log('reuse: primary-runtime, vendor, native tarballs, pnpm store')
  return true
}

export function nativeToolchain() {
  const probes = process.platform === 'win32' ? [['dotnet', '--version']] : [['cc', '--version']]
  if (process.platform === 'darwin') probes.push(['/usr/bin/xcode-select', '-p'],
    ['/usr/bin/xcrun', '--sdk', 'macosx', '--show-sdk-path'], ['/usr/bin/xcrun', '--sdk', 'macosx', '--show-sdk-version'],
    ['/usr/bin/xcrun', 'swift', '--version'])
  const hash = createHash('sha256')
  for (const [bin, ...args] of probes) {
    const result = spawnSync(bin, args, { encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8' } })
    if (result.status !== 0 || !result.stdout.trim()) return null
    hash.update(JSON.stringify([bin, args, result.stdout]))
  }
  return hash.digest('hex')
}

// The integration tree owns the workspace manifests, lockfile, tool configuration and sources.
// Bind the product driver separately: it is not part of that tree.
export function fingerprint(command, native) {
  const hash = createHash('sha256')
  checkWorkspace(hash)
  return {
    target: `${process.platform}-${process.arch}`,
    driver: digest(root, ['package.json', 'scripts']),
    outputs: hash.digest('hex'),
    ...(isMac(command) && { packages: packageDigest(cache) }),
    native: native === undefined ? nativeToolchain() : native,
  }
}

export function takePreviousBuild(previous) {
  const stat = lstatSync(trace, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(trace) !== trace) throw Error('Invalid build record')
  const file = join(previous, 'trace')
  renameSync(trace, file)
  try { return JSON.parse(readFileSync(file)) } catch (error) {
    if (error instanceof SyntaxError) return
    throw error
  }
}

export function planBuild(saved, command, record, version, native) {
  if (saved?.command !== command || saved.engine !== record.engine || saved.node !== process.version ||
      saved.pnpm !== version || !isDeepStrictEqual(saved.product, record.product) ||
      !/^[0-9a-f]{40}$/.test(saved.commit) || !/^[0-9a-f]{40}$/.test(saved.tree)) return 'full'
  const { packages, ...built } = saved.cache ?? {}
  if (!native || !isDeepStrictEqual(built, fingerprint(undefined, native))) return 'full'
  if (saved.commit === record.commit && saved.tree === record.tree) return 'same'
  // An earlier integration commit can disappear after GC. Unknown changes, additions,
  // deletes, mode changes, manifests and tooling changes all require a fresh build.
  let changes
  try {
    if (git(['rev-parse', `${saved.commit}^{tree}`]).trim() !== saved.tree) return 'full'
    changes = git(['diff', '--raw', '--no-renames', saved.tree, record.tree, '--']).trim().split('\n')
  } catch (error) {
    if (error.status === 128) return 'full'
    throw error
  }
  // Other workspaces can be dependencies of the runtime generator itself.
  const source = /^:100644 100644 [a-f0-9]+ [a-f0-9]+ M\tpackages\/(?:client\/olumi-[a-z-]+|fs\/olumi-search)\/src\/.+\.tsx?$/
  return changes.every(line => source.test(line)) ? 'sources' : 'full'
}
