import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, copyFileSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { checkOutput, checkWorkspace, digest, isMac, macTarget, packageCache, trace } from './artifacts.mjs'
import { engine, git, root } from './engine.mjs'
import { sourcePackage } from './compile-delta.mjs'

const cache = join(engine, packageCache)
const primary = join(macTarget, 'runtime/primary-runtime')
const copyOptions = {
  recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true, mode: constants.COPYFILE_FICLONE,
}
// Only pnpm's content-addressed files and registry index. In particular, never
// restore project links or file+*.tgz records keyed by a local package's old name.
const packages = [primary, join(macTarget, 'packed/vendor'), join(macTarget, 'packed/landlock')]
function storeInputs(base) {
  const paths = []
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
function packageDigest(base, inputs) {
  const hash = createHash('sha256')
  function pythonAlias(path) {
    if (dirname(path) !== join(base, primary, 'dependencies/python/bin') || !/\/python3?$/.test(path)) return false
    const link = readlinkSync(path)
    return /^python3\.\d+$/.test(link) && lstatSync(join(dirname(path), link)).isFile()
  }
  for (const name of inputs) {
    const parent = dirname(join(base, name))
    if (realpathSync(parent) !== parent) throw Error(`Redirected package input: ${name}`)
    checkOutput(join(base, name), hash, base, pythonAlias)
  }
  return hash.digest('hex')
}

function matchesLayer(expected, measure) {
  if (!expected) return false
  try {
    return measure() === expected
  } catch (error) {
    if (error.code === 'ENOENT') return false
    throw error
  }
}

function restore(previous, expected, inputs) {
  if (!previous || !inputs.length || !matchesLayer(expected, () => packageDigest(previous, inputs))) return false
  for (const name of inputs) {
    cpSync(join(previous, name), join(cache, name), copyOptions)
  }
  if (packageDigest(cache, inputs) !== expected) throw Error('Package inputs changed while copying')
  return true
}

export function restorePackages(previous, expected, scratch, env) {
  if (!restore(previous, expected.packages, packages)) {
    console.log('rebuild: primary-runtime, vendor, native tarballs')
    return
  }
  console.log('reuse: primary-runtime, vendor, native tarballs')
  env.OLUMI_REUSE_PACKAGES = '1'
  const release = restoreDsh(previous, expected.dsh, scratch)
  if (release) {
    env.OLUMI_REUSE_DSH = '1'
    return release
  }
  // The installed tree supersedes tens of thousands of store files. Only
  // seed the installer when we know the materialized layer is unavailable.
  console.log('rebuild: DSH archives and production dependencies')
  if (restore(previous, expected.store, storeInputs(previous))) console.log('reuse: pnpm store')
}

// Materialized modules are already dereferenced by prepare:dsh. Never restore
// the installer project, its links, the old app or a previous scratch directory.
const dshInputs = { 'dsh': 'dsh', 'packed/dsh': 'archives', 'olumi-archives.json': 'index.json' }

function dshDigest(target, staging = false) {
  const hash = createHash('sha256')
  for (const [name, dest] of Object.entries(dshInputs)) {
    const path = join(target, staging ? dest : name)
    if (realpathSync(dirname(path)) !== dirname(path)) throw Error(`Redirected DSH input: ${name}`)
    hash.update(name)
    checkOutput(path, hash, path, () => false)
  }
  return hash.digest('hex')
}

function restoreDsh(previous, expected, scratch) {
  const source = join(previous, macTarget)
  if (!matchesLayer(expected, () => dshDigest(source))) return false
  const base = join(scratch, 'olumi-base')
  mkdirSync(base, { mode: 0o700 })
  for (const [name, dest] of Object.entries(dshInputs)) cpSync(join(source, name), join(base, dest), copyOptions)
  if (dshDigest(base, true) !== expected) throw Error('DSH inputs changed while copying')
  const staged = join(cache, macTarget, 'olumi-base')
  renameSync(base, staged)
  return () => renameSync(staged, base)
}

export function nativeToolchain() {
  const probes = process.platform === 'win32' ? [['dotnet', '--version']] : [['cc', '--version']]
  if (process.platform === 'darwin') probes.push(['clang++', '--version'], ['/usr/bin/xcode-select', '-p'],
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

// Only the deploy and backups commands load these. Keep unknown scripts in
// the build fingerprint and all scripts in the independent source receipt.
const operations = new Set([
  'backup-copy.mjs', 'backup-copy.py', 'backup-digest.mjs', 'backup-rotation.mjs', 'backups.mjs',
  'deploy.mjs', 'manual-local.mjs', 'manual-macos.mjs', 'manual-upgrade.mjs',
])

export function fingerprint(command, native, priorStore) {
  const hash = createHash('sha256')
  checkWorkspace(hash)
  const scripts = readdirSync(join(root, 'scripts')).sort().filter(name => !operations.has(name))
  return {
    target: `${process.platform}-${process.arch}`,
    driver: digest(root, ['package.json', ...scripts.map(name => join('scripts', name))]),
    checkout: createHash('sha256').update(engine).digest('hex'),
    outputs: hash.digest('hex'),
    ...(isMac(command) && {
      packages: packageDigest(cache, packages),
      // A staged app never reads the installer store. Preserve its original
      // digest, not a new one; restore() must verify it before any later use.
      store: priorStore ?? packageDigest(cache, storeInputs(cache)),
      dsh: dshDigest(join(cache, macTarget)),
    }),
    native: native === undefined ? nativeToolchain() : native,
  }
}

export function takePreviousBuild(previous, release) {
  const stat = lstatSync(trace, { throwIfNoEntry: false })
  if (!stat) return
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(trace) !== trace) throw Error('Invalid build record')
  const file = join(previous, 'trace')
  renameSync(trace, file)
  const bytes = readFileSync(file)
  // A previous formal package is reusable only with its original pinned bytes.
  if (release && release.previous?.receipt !== createHash('sha256').update(bytes).digest('hex')) return
  try { return JSON.parse(bytes) } catch (error) {
    if (error instanceof SyntaxError) return
    throw error
  }
}

export function planBuild(saved, command, record, version, native, changed) {
  if (saved?.command !== command || saved.engine !== record.engine || saved.node !== process.version ||
      saved.pnpm !== version || !isDeepStrictEqual(saved.product, record.product) ||
      !/^[0-9a-f]{40}$/.test(saved.commit) || !/^[0-9a-f]{40}$/.test(saved.tree)) return 'full'
  const { packages, dsh, store, ...built } = saved.cache ?? {}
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
  const paths = changes.map(line => /^:100644 100644 [a-f0-9]+ [a-f0-9]+ M\t(.+)$/.exec(line)?.[1])
  // Keep the original Web/Desktop native-only policy (including .d.ts).
  if (!isMac(command)) {
    const plugin = /^packages\/(?:client\/olumi-[a-z-]+|fs\/olumi-search)\/src\/.+\.tsx?$/
    return paths.every(path => path && plugin.test(path)) ? 'sources' : 'full'
  }
  if (!paths.every(path => path && sourcePackage(path))) return 'full'
  changed.push(...paths)
  return 'sources'
}
