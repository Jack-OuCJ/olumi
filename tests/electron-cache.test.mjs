import assert from 'node:assert/strict'
import childProcess, { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { test } from 'node:test'
import { seedElectron } from '../scripts/electron-cache.mjs'

// Cache.getCacheDirectory for the default v44.11.5 release in @electron/get 5.1.0.
const bucket = '2697a3c4a6d9d54ea3603401b5f12c68071acdb5606f6dd7b13f90fea1e191cc'
const name = `electron-v44.11.5-darwin-${process.arch}.zip`
const archive = join('downloads', bucket, name)
const bytes = 'electron distribution'
const sha256 = createHash('sha256').update(bytes).digest('hex')

function put(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, data)
}

function writeLock(engine, version, integrity) {
  put(join(engine, 'pnpm-lock.yaml'), JSON.stringify({
    importers: { 'apps/desktop': { devDependencies: { electron: { version: `${version}(supports-color@9.4.0)` } } } },
    packages: { [`electron@${version}`]: { resolution: { integrity } } },
  }))
}

function fixture(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'olumi-electron-'))
  t.after(() => dir.remove())
  const state = join(realpathSync(dir.path), '.olumi')
  const engine = join(state, 'engine')
  const modules = join(engine, 'apps/desktop/node_modules')
  const electron = join(engine, 'node_modules/.pnpm/electron@44.11.5_supports-color@9.4.0/node_modules/electron')
  put(join(electron, 'package.json'), JSON.stringify({ name: 'electron', version: '44.11.5' }))
  put(join(electron, 'checksums.json'), JSON.stringify({ [name]: sha256 }))
  // JSON is a YAML subset; keep the synthetic checkout independent of an assembled engine.
  put(join(modules, 'js-yaml/index.js'), 'exports.load = JSON.parse')
  put(join(state, 'package/checksums.json'), JSON.stringify({ [name]: sha256 }))
  const tgz = execFileSync('/usr/bin/tar', ['-czf', '-', 'package/checksums.json'], { cwd: state, env: { COPYFILE_DISABLE: '1' } })
  const cachedPackage = join(state, 'electron-cache/electron-44.11.5.tgz')
  put(cachedPackage, tgz)
  writeLock(engine, '44.11.5', `sha512-${createHash('sha512').update(tgz).digest('base64')}`)
  symlinkSync(relative(modules, electron), join(modules, 'electron'))
  const previous = join(state, 'previous-package-ABC123/cache')
  const current = join(engine, 'apps/desktop/.desktop-build')
  return { state, engine, previous, current, electron, cachedPackage, tgz }
}

function registry(t, response) {
  const run = execFileSync
  const mock = t.mock.method(childProcess, 'execFileSync', (command, args, options) => {
    if (command !== '/usr/bin/curl') return run(command, args, options)
    assert.ok(args.includes('https://registry.npmjs.org/electron/-/electron-44.11.5.tgz'))
    assert.ok(!args.includes('--location') && !args.includes('-L'))
    assert.ok(args.includes('%{http_code}'))
    return response(options.env)
  })
  syncBuiltinESMExports()
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports() })
}

test('a cold start fetches only the locked npm package and rechecks it offline on every run', t => {
  const { engine, state, cachedPackage, tgz } = fixture(t)
  renameSync(join(state, 'electron-cache'), join(state, 'old-cache'))
  let calls = 0
  const before = process.env
  process.env = { PATH: before.PATH, HTTPS_PROXY: 'http://localhost:8111', NO_PROXY: 'example.org', PRIVATE_KEY: 'private' }
  t.after(() => { process.env = before })
  registry(t, env => {
    assert.equal(env.https_proxy, 'http://localhost:8111')
    assert.equal(env.no_proxy, 'example.org')
    assert.equal(env.PRIVATE_KEY, undefined)
    calls++
    return Buffer.concat([tgz, Buffer.from('200')])
  })
  seedElectron(engine)
  assert.deepEqual(readFileSync(cachedPackage), tgz)
  seedElectron(engine)
  assert.equal(calls, 1)
  writeFileSync(cachedPackage, 'tampered')
  assert.throws(() => seedElectron(engine), /Electron.*integrity/i)
})

test('rejects a registry redirect, invalid tarball or redirected package cache without publishing a ZIP', t => {
  const { engine, state, cachedPackage, tgz, previous, current } = fixture(t)
  put(join(previous, archive), bytes)
  const saved = join(state, 'original.tgz')
  renameSync(cachedPackage, saved)
  let response = Buffer.concat([tgz, Buffer.from('302')])
  registry(t, () => response)
  assert.throws(() => seedElectron(engine, previous), /Electron.*registry/i)
  assert.ok(!existsSync(cachedPackage))
  response = Buffer.from('wrong tarball200')
  assert.throws(() => seedElectron(engine, previous), /Electron.*integrity/i)
  assert.ok(!existsSync(cachedPackage))
  symlinkSync(saved, cachedPackage)
  assert.throws(() => seedElectron(engine, previous), /Electron.*cache/i)
  assert.ok(!existsSync(current))
})

test('checks the installed checksum path again after waiting for the registry', t => {
  const { engine, state, cachedPackage, tgz, previous, current, electron } = fixture(t)
  put(join(previous, archive), bytes)
  renameSync(cachedPackage, join(state, 'original.tgz'))
  registry(t, () => {
    const file = join(electron, 'checksums.json')
    const moved = join(state, 'moved.json')
    renameSync(file, moved)
    symlinkSync(moved, file)
    return Buffer.concat([tgz, Buffer.from('200')])
  })
  assert.throws(() => seedElectron(engine, previous), /Electron.*cache/i)
  assert.ok(!existsSync(current))
})

test('rejects a forged checksum list even if it matches the ZIP, including on a cold ZIP miss', t => {
  const { engine, previous, current, electron } = fixture(t)
  const bad = 'not the locked Electron distribution'
  put(join(electron, 'checksums.json'), JSON.stringify({ [name]: createHash('sha256').update(bad).digest('hex') }))
  put(join(previous, archive), bad)
  assert.throws(() => seedElectron(engine, previous), /Electron.*checksum/i)
  assert.ok(!existsSync(current))
  assert.throws(() => seedElectron(engine), /Electron.*checksum/i)
})

test('rejects a self-consistent installed Electron when the desktop importer locks another version', t => {
  const { engine, previous, current } = fixture(t)
  put(join(previous, archive), bytes)
  writeLock(engine, '44.11.6')
  assert.throws(() => seedElectron(engine, previous), /Electron version.*lock/i)
  assert.ok(!existsSync(current))
})

test('missing or changed lock integrity cannot authenticate the previously verified package', t => {
  const { engine, previous, current } = fixture(t)
  put(join(previous, archive), bytes)
  seedElectron(engine)
  writeLock(engine, '44.11.5')
  assert.throws(() => seedElectron(engine, previous), /Electron.*integrity/i)
  writeLock(engine, '44.11.5', `sha512-${Buffer.alloc(64).toString('base64')}`)
  assert.throws(() => seedElectron(engine, previous), /Electron.*integrity/i)
  assert.ok(!existsSync(current))
})

test('requires matching lock and metadata, except in a checkout with neither', t => {
  const { state, engine, electron } = fixture(t)
  const dependency = join(engine, 'apps/desktop/node_modules/electron')
  const lock = join(engine, 'pnpm-lock.yaml')
  renameSync(join(electron, 'checksums.json'), join(state, 'checksums'))
  assert.throws(() => seedElectron(engine), /Electron/)
  renameSync(dependency, join(state, 'dependency'))
  assert.throws(() => seedElectron(engine), /Electron/)
  renameSync(lock, join(state, 'lock'))
  assert.doesNotThrow(() => seedElectron(engine))
  put(join(engine, 'apps/desktop/package.json'), JSON.stringify({ devDependencies: { electron: '^44.11.5' } }))
  assert.throws(() => seedElectron(engine), /Electron/)
  renameSync(join(state, 'dependency'), dependency)
  assert.throws(() => seedElectron(engine), /Electron/)
  symlinkSync(join(state, 'lock'), lock)
  assert.throws(() => seedElectron(engine), /Electron/)
})

test('only the target Electron archive reaches the fresh downloader cache, as an independent copy', t => {
  const { engine, previous, current } = fixture(t)
  put(join(previous, archive), bytes)
  put(join(previous, 'targets/old/app'), 'previous app')
  seedElectron(engine, previous)
  assert.equal(readFileSync(join(current, archive), 'utf8'), bytes)
  assert.ok(!existsSync(join(current, 'targets')))
  writeFileSync(join(current, archive), 'modified')
  assert.equal(readFileSync(join(previous, archive), 'utf8'), bytes)
})

test('a missing, wrong-target or corrupt ZIP leaves a clean cache miss for the downloader', t => {
  const { engine, previous, current } = fixture(t)
  const wrongArch = process.arch === 'arm64' ? 'x64' : 'arm64'
  put(join(previous, 'downloads', bucket, `electron-v44.11.5-darwin-${wrongArch}.zip`), bytes)
  seedElectron(engine, previous)
  assert.ok(!existsSync(current))
  put(join(previous, archive), 'truncated')
  put(join(previous, 'downloads', bucket, 'SHASUMS256.txt'), `${'0'.repeat(64)} *${name}`)
  seedElectron(engine, previous)
  assert.ok(!existsSync(current))
})

test('an interrupted round with no previous download can seed from an independent verified copy', t => {
  const { state, engine, previous, current } = fixture(t)
  put(join(previous, archive), bytes)
  seedElectron(engine, previous)
  writeFileSync(join(previous, archive), 'damaged old download')
  writeFileSync(join(current, archive), 'damaged new download')
  renameSync(current, join(state, 'interrupted'))
  seedElectron(engine, undefined)
  assert.equal(readFileSync(join(current, archive), 'utf8'), bytes)
})

test('rechecks the persistent copy and repairs it only from a valid prior download', t => {
  const { state, engine, previous, current } = fixture(t)
  put(join(state, 'electron-cache', name), 'corrupt')
  seedElectron(engine, undefined)
  assert.ok(!existsSync(current))
  put(join(previous, archive), bytes)
  seedElectron(engine, previous)
  assert.equal(readFileSync(join(current, archive), 'utf8'), bytes)
  renameSync(current, join(state, 'interrupted'))
  seedElectron(engine, undefined)
  assert.equal(readFileSync(join(current, archive), 'utf8'), bytes)
})

test('rejects foreign cache paths and redirected or hard-linked previous downloads', t => {
  const { state, engine, previous, current } = fixture(t)
  const foreign = join(dirname(state), 'other/.olumi/previous-package-ABC123/cache')
  put(join(foreign, archive), bytes)
  assert.throws(() => seedElectron(engine, foreign), /cache/i)
  assert.throws(() => seedElectron(engine, relative(process.cwd(), previous)), /cache/i)
  mkdirSync(previous, { recursive: true })
  symlinkSync(join(foreign, 'downloads'), join(previous, 'downloads'))
  assert.throws(() => seedElectron(engine, previous), /cache/i)
  renameSync(join(previous, 'downloads'), join(previous, 'moved'))
  mkdirSync(dirname(join(previous, archive)), { recursive: true })
  linkSync(join(foreign, archive), join(previous, archive))
  assert.throws(() => seedElectron(engine, previous), /cache/i)
  assert.ok(!existsSync(current))
})

test('refuses redirected cache destinations before any write, including a cold miss', t => {
  const { state, engine, previous, current } = fixture(t)
  const outside = join(dirname(state), 'outside')
  mkdirSync(outside)
  symlinkSync(outside, current)
  assert.throws(() => seedElectron(engine, undefined), /cache/i)
  put(join(previous, archive), bytes)
  assert.throws(() => seedElectron(engine, previous), /cache/i)
  assert.ok(!existsSync(join(outside, 'downloads')))
  renameSync(join(state, 'electron-cache'), join(state, 'old-cache'))
  renameSync(current, join(state, 'electron-cache'))
  assert.throws(() => seedElectron(engine, previous), /cache/i)
  assert.ok(!existsSync(join(outside, name)))
  assert.ok(!existsSync(current))
})

test('trusts neither redirected dependency metadata nor a version inconsistent with the pnpm install', t => {
  const { state, engine, previous, current, electron } = fixture(t)
  put(join(previous, archive), bytes)
  const checksums = join(electron, 'checksums.json')
  const outside = join(dirname(state), 'external-checksums')
  renameSync(checksums, outside)
  symlinkSync(outside, checksums)
  assert.throws(() => seedElectron(engine, previous), /Electron/)
  renameSync(outside, checksums)
  writeFileSync(join(electron, 'package.json'), JSON.stringify({ name: 'electron', version: '44.11.6' }))
  assert.throws(() => seedElectron(engine, previous), /Electron/)
  writeFileSync(join(electron, 'package.json'), JSON.stringify({ name: 'electron', version: '44.11.5' }))
  const foreign = join(dirname(state), 'external-electron')
  renameSync(electron, foreign)
  symlinkSync(foreign, electron)
  assert.throws(() => seedElectron(engine, previous), /Electron/)
  assert.ok(!existsSync(current))
})
