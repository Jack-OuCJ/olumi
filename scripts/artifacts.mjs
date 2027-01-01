import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { engine, git, lock, product, state } from './engine.mjs'

const web = 'apps/web/dist'
const clientRecord = '.dsh-build/client-build-environment.json'
const shell = 'apps/desktop/lib'
const host = 'apps/desktop-host/lib'
const icon = 'apps/desktop/resources/olumi/M59-Mac-Light'
export const packageCache = 'apps/desktop/.desktop-build'
export const macTarget = `targets/mac-${process.arch}`
const macStage = `${packageCache}/${macTarget}/local-install`
const bundle = join(engine, macStage, 'olumi.app')
export const trace = join(state, 'build.json')
export const isMac = command => command === 'mac' || command === 'mac-development'
export const needsDesktop = command => isMac(command) || ['desktop', 'verify'].includes(command)

export function productDigest(root) {
  const inputs = ['package.json', 'scripts', 'engine', 'product', 'tests', 'modules', 'plugins', 'desktop', 'docs']
  return digest(root, inputs.filter(name => existsSync(join(root, name))))
}

export const receiptDigest = bytes => createHash('sha256').update(bytes).digest('hex')

export function digest(dir, names) {
  const hash = createHash('sha256')
  function visit(name) {
    const path = join(dir, name)
    const stat = lstatSync(path)
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) visit(join(name, child))
    } else {
      if (!stat.isFile() || realpathSync(path) !== path) throw Error(`Unexpected build link: ${name}`)
      hash.update(JSON.stringify([name, stat.mode & 0o111, stat.size])).update(readFileSync(path))
    }
  }
  for (const name of names) visit(name)
  return hash.digest('hex')
}

// SwiftPM creates this alias beside the target, which is itself inspected during the walk.
function swiftReleaseAlias(path) {
  const match = /^packages\/computer-use\/cua-macos\/native\/\.build\/runtime-(arm64|x86_64)\/release$/.exec(relative(engine, path))
  if (!match) return false
  const target = `${match[1]}-apple-macosx/release`
  return readlinkSync(path) === target && realpathSync(path) === join(dirname(path), target)
    && lstatSync(join(dirname(path), target)).isDirectory()
}

// Directory link counts include subdirectories; only regular files must have a single name.
export function checkOutput(path, hash, base = engine, allowedAlias = swiftReleaseAlias) {
  const stat = lstatSync(path)
  hash?.update(JSON.stringify([relative(base, path), stat.mode, stat.isDirectory() ? 0 : stat.size]))
  if (stat.isSymbolicLink() && allowedAlias(path)) {
    hash?.update(readlinkSync(path))
    return
  }
  if (stat.isDirectory()) {
    for (const child of readdirSync(path).sort()) checkOutput(join(path, child), hash, base, allowedAlias)
  } else if (!stat.isFile() || stat.nlink !== 1) {
    throw Error(`Unexpected build link or special file: ${path}`)
  } else hash?.update(readFileSync(path))
}

// The packager deletes children of packed and writes into multiple sibling trees.
// Check parents before descending, without following any aliases inside packaged apps.
function checkPackageParents(path) {
  for (const name of ['downloads', 'pnpm-store', 'targets', macTarget, `${macTarget}/packed`, `${macTarget}/local-install`]) {
    const parent = join(path, name)
    const stat = lstatSync(parent, { throwIfNoEntry: false })
    if (stat && !stat.isDirectory()) throw Error(`Redirected packaging directory: ${parent}`)
  }
  const target = join(path, macTarget)
  if (lstatSync(target, { throwIfNoEntry: false })) {
    for (const entry of readdirSync(target, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) throw Error(`Unexpected packaging link: ${entry.name}`)
    }
  }
}

// Git status omits the outputs tools overwrite. Inspect them before any writes,
// and again before trusting an engine reader that follows file links.
export function checkWorkspace(hash) {
  const ignored = git(['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])
  const generated = []
  for (const name of ignored.split('\0').filter(Boolean)) {
    if (/(^|\/)\.(env(\.|$)|npmrc$)/i.test(name)) throw Error(`Unexpected local configuration: ${name}`)
    const path = join(engine, name.replace(/\/$/, ''))
    if (lstatSync(path).isSymbolicLink()) throw Error(`Unexpected build link: ${name}`)
    if (name === `${packageCache}/`) {
      checkPackageParents(path)
      continue
    }
    if (!/(^|\/)node_modules\/$/.test(name)) {
      checkOutput(path, hash)
      if (/^(?:apps|packages|vendor|native)\/.+\/lib\/$/.test(name) || /(^|\/)tsconfig[^/]*\.tsbuildinfo$/.test(name)) {
        generated.push(path)
      }
      continue
    }
    for (const child of ['.bin', '.pnpm', '.modules.yaml', '.bin/pnpm']) {
      const stat = lstatSync(join(path, child), { throwIfNoEntry: false })
      if (stat?.isSymbolicLink() || (stat?.isFile() && stat.nlink !== 1)) throw Error(`Redirected ${name}${child}`)
    }
  }
  return generated
}

export function quarantinePlugin(dir, previous) {
  checkWorkspace()
  const entries = [`${dir}/lib/index.js`, `${dir}/lib/client.js`]
  if (git(['ls-files', '--', ...entries, clientRecord])) throw Error('Tracked files in plugin output')
  // A partial rebuild invalidates both receipts, not the shell or sibling plugins.
  for (const path of [trace, join(engine, clientRecord), ...entries.map(name => join(engine, name))]) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    if (realpathSync(path) !== path || !stat.isFile() || stat.nlink !== 1) throw Error(`Unexpected build path: ${path}`)
    renameSync(path, join(previous, path === trace ? 'trace' : relative(engine, path).replaceAll('/', '-')))
  }
  return () => {
    checkWorkspace()
    for (const entry of entries) artifact(entry)
    return digest(engine, entries)
  }
}

export function retainPackage() {
  // Start every packaging run with an empty cache. Preserve previous apps and nested
  // links as one opaque directory; no tool may write through a previous package tree.
  const cache = join(engine, packageCache)
  if (lstatSync(cache, { throwIfNoEntry: false })) {
    if (git(['ls-files', '--', packageCache])) throw Error('Tracked files in package cache')
    if (realpathSync(cache) !== cache || !lstatSync(cache).isDirectory()) throw Error(`Invalid packaging path: ${cache}`)
    const backup = mkdtempSync(join(state, 'previous-package-'))
    const retained = join(backup, 'cache')
    renameSync(cache, retained)
    console.log(`Previous desktop package retained in ${backup}`)
    return retained
  }
}

export function quarantineArtifacts(command, previous) {
  const generated = checkWorkspace()
  const dirs = needsDesktop(command) ? [web, shell, host] : [web]
  if (git(['ls-files', '--', ...dirs, clientRecord])) throw Error('Tracked files in build output')
  const record = join(engine, clientRecord)
  // Bundlers with clean:false can otherwise leave old shared-[hash].js files in npm pack.
  const paths = [record, ...dirs.map(dir => join(engine, dir)), ...generated]
  for (const [index, path] of [...new Set(paths)].entries()) {
    const stat = lstatSync(path, { throwIfNoEntry: false })
    if (!stat) continue
    const file = path === record || path.endsWith('.tsbuildinfo')
    if (realpathSync(path) !== path || !(file ? stat.isFile() && stat.nlink === 1 : stat.isDirectory())) {
      throw Error(`Unexpected build path: ${path}`)
    }
    renameSync(path, join(previous, String(index)))
  }
}

export class StaleArtifact extends Error {}

function artifact(path) {
  const file = join(engine, path)
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) throw new StaleArtifact(`Invalid or missing artifact: ${path}`)
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file) throw Error(`Unexpected artifact link or special file: ${path}`)
  if (!stat.size) throw new StaleArtifact(`Invalid or missing artifact: ${path}`)
  return readFileSync(file)
}

// DSH owns the complete list of dynamic client entry points, split chunks, maps and assets.
// Pin the verified native digest in our receipt, not just a path to a replaceable record.
function clientArtifacts(command, commit, env) {
  const expected = { DSH_CLIENT_COMMIT_HASH: commit.slice(0, 7), DSH_CLIENT_VERSION: lock.version }
  // The unsigned macOS packager consumes the local profile, not ordinary desktop output.
  if (isMac(command)) expected.DSH_CLIENT_BUILD_PROFILE = 'local'
  return JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { readClientBuildRecord } from './scripts/client-build-environment.ts'
    console.log(JSON.stringify(readClientBuildRecord(process.cwd(), JSON.parse(process.argv[1]))))
  `, JSON.stringify(expected)], { cwd: engine, env, encoding: 'utf8' }))
}

// Evaluate the same unsigned local configuration as the packager, outside the caller's profile.
function desktopArtifacts(env) {
  for (const [app, entry] of [['desktop', 'main.js'], ['desktop-host', 'index.js']]) {
    const manifest = JSON.parse(artifact(`apps/${app}/package.json`))
    if (manifest.version !== lock.version || manifest.main !== `lib/${entry}`) throw Error(`Wrong ${app} manifest`)
  }
  const paths = [`${shell}/main.js`, `${shell}/preload-app.cjs`, `${host}/index.js`, `${icon}.icns`, `${icon}.png`]
  for (const path of paths) artifact(path)
  const config = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { localUnsignedPackageEnvironment } from './apps/desktop/scripts/desktop-package-environment.mjs'
    import { createElectronBuilderConfig } from './apps/desktop/scripts/electron-builder-config.mjs'
    const env = { ...localUnsignedPackageEnvironment({}), DSH_DESKTOP_STAGE_LOCAL: '1' }
    const c = createElectronBuilderConfig(env, 'darwin', 'arm64')
    console.log(JSON.stringify({ appId: c.appId, name: c.productName, executable: c.executableName,
      local: c.extraMetadata.dshLocalDeployment, checkout: c.extraMetadata.dshLocalCheckout,
      icon: c.mac.icon, about: c.extraResources.find(r => r.to === 'icon.png')?.from }))
  `], { cwd: engine, env, encoding: 'utf8' }))
  if (config.name !== product.name || config.appId !== product.appId || config.executable !== 'DeepSeek Harness' ||
      config.checkout !== engine || config.local !== true || config.icon !== join(engine, `${icon}.icns`) ||
      config.about !== join(engine, `${icon}.png`)) throw Error('Unexpected desktop identity')
  return { name: config.name, appId: config.appId, executable: config.executable, sha256: digest(engine, paths) }
}

export function stagedApp() {
  for (let path = bundle; path !== engine; path = dirname(path)) {
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (entry && !entry.isDirectory()) throw Error(`Invalid staging directory: ${path}`)
  }
  return lstatSync(bundle, { bigint: true, throwIfNoEntry: false })?.birthtimeNs
}

function macArtifact(commit, env) {
  if (!stagedApp()) throw Error(`Missing ${bundle}`)
  // The engine's read-only inspector checks the plist, executable, ASAR and all internal links.
  const result = JSON.parse(execFileSync(process.execPath, ['--import', 'tsx/esm', '--input-type=module', '-e', `
    import { inspectBundle } from './apps/desktop/scripts/macos-deployment-bundle.ts'
    console.log(JSON.stringify(inspectBundle(process.argv[1])))
  `, bundle], { cwd: engine, env, encoding: 'utf8' }))
  if (result.commit !== commit || result.version !== lock.version || !/^[0-9a-f]{64}$/.test(result.digest)) {
    throw new StaleArtifact('Staged olumi.app does not match the integration commit')
  }
  const name = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleDisplayName', 'raw', '-o', '-', join(bundle, 'Contents/Info.plist')],
    { env, encoding: 'utf8' }).trim()
  if (name !== product.name || !artifact(`${macStage}/olumi.app/Contents/Resources/icon.png`)
    .equals(artifact(`${icon}.png`))) throw new StaleArtifact('Staged olumi.app identity mismatch')
  return { ...result, path: `${macStage}/olumi.app` }
}

export function inspectArtifacts(command, commit, env) {
  const html = artifact(`${web}/index.html`).toString()
  const scripts = [...html.matchAll(/<script\b[^>]*\bsrc="\.\/(assets\/[\w.-]+\.js)"/g)]
  if (!scripts.length) throw Error('Missing Web entry script')
  for (const [, script] of scripts) artifact(`${web}/${script}`)
  const artifacts = { [web]: digest(engine, [web]), client: clientArtifacts(command, commit, env) }
  if (needsDesktop(command)) artifacts.desktop = desktopArtifacts(env)
  if (isMac(command)) artifacts.mac = macArtifact(commit, env)
  return artifacts
}
