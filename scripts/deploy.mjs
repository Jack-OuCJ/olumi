import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

// Use the trusted packaging checkout, not a development build or a copied .app.
export async function deploy(args) {
  const { dirtyCheckout, git, lock, product, root } = await import('./engine.mjs')
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { from: { type: 'string' }, check: { type: 'boolean' } } })
  if (process.platform !== 'darwin') throw Error('Deployment requires macOS')
  if (!positionals.every(isAbsolute)) throw Error('Pass only absolute SQLite database paths')
  const checkout = resolve(values.from ?? root)
  const state = join(checkout, '.olumi')
  const cwd = join(state, 'engine')
  const file = join(state, 'build.json')
  if (!lstatSync(file).isFile() || realpathSync(file) !== file) throw Error('Invalid macOS build record')
  const record = JSON.parse(readFileSync(file))
  const mac = record.artifacts?.mac
  const path = `apps/desktop/.desktop-build/targets/mac-${process.arch}/local-install/olumi.app`
  if (record.command !== 'mac' || record.source?.kind !== 'clean' || record.engine !== lock.commit || record.product?.name !== product.name ||
      record.product.appId !== product.appId || mac?.path !== path || mac.commit !== record.commit ||
      mac.version !== record.engineVersion || !/^[a-f0-9]{64}$/.test(mac.digest)) throw Error('Expected a clean olumi macOS package')
  const run = args => git(args, { cwd }).trim()
  const app = join(cwd, path)
  if (realpathSync(app) !== app || !lstatSync(app).isDirectory() || lstatSync(join(state, 'prepare.lock'), { throwIfNoEntry: false }) ||
      run(['rev-parse', '--show-toplevel', 'HEAD', 'HEAD^{tree}']) !== [cwd, mac.commit, record.tree].join('\n') || dirtyCheckout(run)) {
    throw Error('Busy or changed olumi package checkout')
  }
  const env = { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  execFileSync(process.execPath, ['--import', 'tsx/esm', import.meta.filename, values.check ? 'check' : 'request',
    mac.digest, app, mac.commit, mac.version, ...positionals], { cwd, env, stdio: 'inherit' })
}

// Keep the continuation and its backup verifier together. Resolve their other
// imports beside the staged package, without modifying an older clean build.
async function continuation(scripts) {
  const entry = new URL('../desktop/desktop/scripts/deploy-macos-local.ts', import.meta.url).href
  const bundle = new URL('macos-deployment-bundle.ts', entry).href
  const hooks = registerHooks({ resolve(name, context, next) {
    const parent = context.parentURL
    if (parent !== entry && parent !== bundle) return next(name, context)
    if (parent === entry && name === './macos-deployment-bundle.ts') return next(name, context)
    return next(name, { ...context, parentURL: new URL(basename(parent), scripts).href })
  } })
  try {
    const { deployStaged } = await import(entry)
    const { inspectBundle } = await import(bundle)
    return { deployStaged, inspectBundle }
  } finally { hooks.deregister() }
}

if (import.meta.main) {
  const [mode, ...args] = process.argv.slice(2)
  const scripts = pathToFileURL(resolve('apps/desktop/scripts') + '/')
  const { deployStaged, inspectBundle } = await continuation(scripts)
  if (process.platform !== 'darwin' || typeof deployStaged !== 'function') throw Error('Invalid deployment')
  if (mode === 'request' || mode === 'check') {
    const [digest, app, commit, version, ...databases] = args
    const { createDeploymentCommand } = await import(new URL('macos-deployment-command.ts', scripts))
    const target = inspectBundle(app)
    if (target.commit !== commit || target.digest !== digest || target.version !== version) throw Error('Staged olumi.app changed')
    console.log(`Verified ${app} | ${commit} | ${digest}`)
    if (mode === 'request') {
      const parent = join(homedir(), 'Library/Application Support/DSH Local Deployments')
      mkdirSync(parent, { recursive: true, mode: 0o700 })
      const { record, script } = createDeploymentCommand(parent, process.cwd(), import.meta.filename, databases)
      writeFileSync(join(record, 'target.sha256'), digest, { flag: 'wx', mode: 0o600 })
      console.log(`Deployment record: ${record}`)
      execFileSync('/usr/bin/open', ['-g', '-a', 'Terminal', script], { env: { HOME: homedir() }, timeout: 15_000 })
    }
  } else {
    if (!isAbsolute(mode) || !args.every(isAbsolute)) throw Error('Invalid deployment paths')
    const digest = readFileSync(join(mode, 'target.sha256'), 'utf8')
    if (!/^[a-f0-9]{64}$/.test(digest)) throw Error('Invalid deployment fingerprint')
    await deployStaged(mode, args, digest)
  }
}
