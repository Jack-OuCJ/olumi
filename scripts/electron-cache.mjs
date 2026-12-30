import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  closeSync, constants, copyFileSync, lstatSync, mkdirSync, mkdtempDisposableSync,
  openSync, readFileSync, readSync, realpathSync, renameSync, writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { downloadEnvironment } from './downloads.mjs'

// A missing leaf must not hide a redirected parent, especially in the persistent cache.
function regularFile(root, path) {
  let current = root
  for (const part of relative(root, path).split(sep)) {
    current = join(current, part)
    const stat = lstatSync(current, { throwIfNoEntry: false })
    if (!stat) return false
    if (current === path ? !stat.isFile() || stat.nlink !== 1 : !stat.isDirectory()) {
      throw Error(`Unsafe Electron cache path: ${current}`)
    }
  }
  return true
}

function digest(path) {
  const hash = createHash('sha256')
  const chunk = Buffer.allocUnsafe(1024 * 1024)
  const fd = openSync(path, 'r')
  try {
    for (;;) {
      const length = readSync(fd, chunk)
      if (!length) return hash.digest('hex')
      hash.update(chunk.subarray(0, length))
    }
  } finally {
    closeSync(fd)
  }
}

// Keep the engine's YAML parser out of the product process and its environment.
function lockedRelease(desktop, lockfile) {
  return JSON.parse(execFileSync(process.execPath, ['-e', `
    const parser = require.resolve('./node_modules/js-yaml')
    const root = require('node:path').resolve('../..')
    if (!parser.startsWith(root + '/')) throw Error('Redirected Electron lock parser')
    const lock = require(parser).load(require('node:fs').readFileSync(0, 'utf8'))
    const entry = lock?.importers?.['apps/desktop']?.devDependencies?.electron?.version
    const version = typeof entry === 'string' && entry.split('(')[0]
    const integrity = lock?.packages?.['electron@' + version]?.resolution?.integrity
    console.log(JSON.stringify({ version, integrity }))
  `], { cwd: desktop, env: {}, input: readFileSync(lockfile) }))
}

function fetchPackage(version) {
  const url = `https://registry.npmjs.org/electron/-/electron-${version}.tgz`
  const response = execFileSync('/usr/bin/curl', [
    '-q', '--fail', '--silent', '--show-error', '--retry', '2', '--connect-timeout', '10', '--max-time', '30',
    '--max-filesize', '1048576', '--write-out', '%{http_code}', url,
  ], { env: downloadEnvironment() })
  if (response.subarray(-3).toString() !== '200') throw Error('Unexpected Electron npm registry response')
  return response.subarray(0, -3)
}

// Verify the compressed bytes before reading the checksum list, without extracting to disk.
function officialChecksums(state, { version, integrity }) {
  const cached = join(state, 'electron-cache', `electron-${version}.tgz`)
  if (!/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) throw Error('Missing Electron integrity in workspace lock')
  const hit = regularFile(state, cached)
  if (hit && lstatSync(cached).size > 1048576) throw Error('Oversized Electron npm package')
  const tgz = hit ? readFileSync(cached) : fetchPackage(version)
  if (`sha512-${createHash('sha512').update(tgz).digest('base64')}` !== integrity) {
    throw Error('Electron npm package integrity does not match the lock')
  }
  const checksums = execFileSync('/usr/bin/tar', ['-xzOf', '-', 'package/checksums.json'], { input: tgz, env: {} })
  if (!hit) {
    const scratch = mkdtempDisposableSync(join(state, 'electron-package-'))
    try {
      const copy = join(scratch.path, 'package.tgz')
      writeFileSync(copy, tgz, { flag: 'wx' })
      mkdirSync(dirname(cached), { recursive: true, mode: 0o700 })
      publish(copy, cached)
    } finally {
      scratch.remove()
    }
  }
  return checksums
}

// Use the same Electron installation as prepare-runtime, after the frozen pnpm install.
function release(engine, desktop) {
  const dependency = join(desktop, 'node_modules/electron')
  const lockfile = join(engine, 'pnpm-lock.yaml')
  const hasLock = regularFile(engine, lockfile)
  const hasDependency = lstatSync(dependency, { throwIfNoEntry: false })
  if (!hasLock && !hasDependency) {
    const app = join(desktop, 'package.json')
    if (!regularFile(engine, app) || !JSON.parse(readFileSync(app)).devDependencies?.electron) return
  }
  if (!hasLock || !hasDependency) throw Error('Missing Electron dependency or workspace lock')
  const electron = realpathSync(dependency)
  const installed = /^node_modules\/\.pnpm\/electron@(\d+\.\d+\.\d+)(?:_[^/]+)?\/node_modules\/electron$/.exec(relative(engine, electron))
  if (realpathSync(dirname(dependency)) !== dirname(dependency) || (!installed && electron !== dependency)) {
    throw Error('Redirected Electron dependency')
  }
  const manifest = join(electron, 'package.json')
  const checksums = join(electron, 'checksums.json')
  if (!regularFile(engine, manifest) || !regularFile(engine, checksums)) throw Error('Missing Electron metadata')
  const { name: pkg, version } = JSON.parse(readFileSync(manifest))
  if (pkg !== 'electron' || typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version) || (installed && installed[1] !== version)) {
    throw Error('Invalid Electron dependency version')
  }
  const lock = lockedRelease(desktop, lockfile)
  if (lock.version !== version) throw Error('Electron version does not match the desktop lock')
  const official = officialChecksums(dirname(engine), lock)
  if (realpathSync(dependency) !== electron || !regularFile(engine, checksums) || !official.equals(readFileSync(checksums))) {
    throw Error('Electron checksums differ from the locked npm package')
  }
  const name = `electron-v${version}-darwin-${process.arch}.zip`
  const checksum = JSON.parse(official)[name]
  if (!/^[0-9a-f]{64}$/.test(checksum)) throw Error(`Missing Electron checksum for ${name}`)
  // @electron/get hashes the release URL without its filename or trailing slash.
  const url = `https://github.com/electron/electron/releases/download/v${version}`
  const bucket = createHash('sha256').update(url).digest('hex')
  return { name, checksum, archive: join('downloads', bucket, name) }
}

function publish(source, destination) {
  // Recheck after the potentially long copy and hash, not just before opening the source.
  const parent = dirname(destination)
  if (realpathSync(parent) !== parent) throw Error(`Redirected Electron cache: ${parent}`)
  renameSync(source, destination)
}

// Under the prepare lock, publish only a verified private copy into the empty package tree.
export function seedElectron(engine, previousCache) {
  const state = dirname(engine)
  if (previousCache !== undefined && (resolve(previousCache) !== previousCache ||
      !/^previous-package-[\w-]+\/cache$/.test(relative(state, previousCache)))) {
    throw Error('Unexpected previous Electron cache')
  }
  const desktop = join(engine, 'apps/desktop')
  const current = join(desktop, '.desktop-build')
  if (realpathSync(desktop) !== desktop || lstatSync(current, { throwIfNoEntry: false })) {
    throw Error(`Expected a fresh Electron cache: ${current}`)
  }
  const target = release(engine, desktop)
  if (!target) return
  const { name, checksum, archive } = target
  const saved = join(state, 'electron-cache', name)
  const flags = constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE
  for (const source of [saved, previousCache && join(previousCache, archive)]) {
    if (!source || !regularFile(state, source)) continue
    const scratch = mkdtempDisposableSync(join(state, 'electron-seed-'))
    try {
      const staging = join(scratch.path, 'cache')
      const copy = join(staging, archive)
      mkdirSync(dirname(copy), { recursive: true })
      copyFileSync(source, copy, flags)
      if (digest(copy) !== checksum) continue
      if (source !== saved) {
        mkdirSync(dirname(saved), { recursive: true, mode: 0o700 })
        const backup = join(scratch.path, 'verified')
        copyFileSync(copy, backup, flags)
        publish(backup, saved)
      }
      publish(staging, current)
      console.log(`Reusing verified ${name}`)
      break
    } finally {
      scratch.remove()
    }
  }
  return { [name]: checksum }
}
