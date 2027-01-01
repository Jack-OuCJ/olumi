import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual, parseArgs } from 'node:util'
import { dirtyCheckout, git, lock, product, root } from './engine.mjs'
import { productDigest, receiptDigest } from './artifacts.mjs'

function readReceipt(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file) throw Error('Invalid macOS build record')
  return readFileSync(file)
}

// The caller chooses a trusted packaging checkout, never a loose .app.
function candidate(cwd, expected) {
  const state = dirname(cwd), checkout = dirname(state)
  if (cwd !== join(checkout, '.olumi/engine')) throw Error('Invalid macOS checkout')
  // The expected digest comes from the operator's separate release record.
  const bytes = readReceipt(join(state, 'build.json'))
  if (receiptDigest(bytes) !== expected) throw Error('Build receipt differs from expected release')
  const record = JSON.parse(bytes)
  const mac = record.artifacts?.mac
  const path = `apps/desktop/.desktop-build/targets/mac-${process.arch}/local-install/olumi.app`
  if (record.command !== 'mac' || record.source?.kind !== 'clean' || record.engine !== lock.commit || !isDeepStrictEqual(record.product, product) ||
      !/^[a-f0-9]{40}$/.test(record.tree) || record.engineVersion !== lock.version || !/^[a-f0-9]{40}$/.test(record.source.commit) ||
      mac?.path !== path || mac.commit !== record.commit ||
      mac.version !== record.engineVersion || !/^[a-f0-9]{64}$/.test(mac.digest)) throw Error('Expected a clean olumi macOS package')
  for (const [dir, commit] of [[checkout, record.source.commit], [cwd, mac.commit]]) {
    const run = args => git(args, { cwd: dir }).trim()
    if (run(['rev-parse', '--show-toplevel', 'HEAD']) !== `${dir}\n${commit}` || dirtyCheckout(run)) {
      throw Error('Changed olumi package checkout')
    }
  }
  const source = join(cwd, path)
  const integration = { product, engine: lock.commit, engineVersion: lock.version, tree: record.tree, commit: record.commit }
  if (!isDeepStrictEqual(JSON.parse(readReceipt(join(state, 'candidate.json'))), integration) ||
      productDigest(checkout) !== record.source.sha256) throw Error('Changed product inputs or stale candidate')
  if (realpathSync(source) !== source || !lstatSync(source).isDirectory() ||
      git(['show', '-s', '--format=%T %P', 'HEAD'], { cwd }).trim() !== `${record.tree} ${lock.commit}` ||
      git(['rev-parse', `${lock.commit}^{tree}`], { cwd }).trim() !== lock.baseTree) throw Error('Invalid package checkout')
  const { version, commit, digest } = mac
  return { source, target: { version, commit, digest }, product: record.source.commit }
}

export async function deploy(args) {
  const { values, positionals: databases } = parseArgs({ args, allowPositionals: true, options: {
    from: { type: 'string' }, check: { type: 'boolean' }, approve: { type: 'string' }, expected: { type: 'string' },
    'data-dir': { type: 'string', multiple: true, default: [] },
  } })
  if (process.platform !== 'darwin') throw Error('Deployment requires macOS')
  if (values.check ? values.approve !== undefined : !/^[a-f0-9]{64}$/.test(values.approve)) {
    throw Error('Use --check first, then --approve <SHA-256> only for an authorized deployment')
  }
  if (!/^[a-f0-9]{64}$/.test(values.expected)) throw Error('Pass --expected <receipt SHA-256> from the trusted release record')
  const directories = values['data-dir']
  if (![...directories, ...databases].every(isAbsolute)) throw Error('Pass only absolute data paths')
  const cwd = resolve(values.from ?? root, '.olumi/engine')
  const build = candidate(cwd, values.expected)
  if (!values.check && values.approve !== build.target.digest) throw Error('Approved package changed')
  const env = { HOME: homedir(), PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
  // Stay attached to the owner's independent terminal, outside the Desktop being stopped.
  execFileSync(process.execPath, ['--import', 'tsx/esm', import.meta.filename, JSON.stringify({
    build, directories, databases, check: !!values.check, approve: values.approve, expected: values.expected,
  })], { cwd, env, stdio: 'inherit' })
}

// Use the current verifier with the trusted packaging engine's dependencies.
async function verifier(cwd) {
  const bundle = new URL('../desktop/desktop/scripts/macos-deployment-bundle.ts', import.meta.url).href
  const parentURL = pathToFileURL(join(cwd, 'apps/desktop/scripts', basename(bundle))).href
  const hooks = registerHooks({ resolve(name, context, next) {
    return next(name, context.parentURL === bundle ? { ...context, parentURL } : context)
  } })
  try { return (await import(bundle)).inspectBundle } finally { hooks.deregister() }
}

async function run({ build, directories, databases, check, approve, expected }) {
  const cwd = process.cwd(), guard = join(dirname(cwd), 'prepare.lock')
  assert.ok(process.platform === 'darwin' && (check === true || approve === build.target.digest))
  if (lstatSync(guard, { throwIfNoEntry: false })) throw Error('Busy package checkout')
  if (!check) writeFileSync(guard, `${process.pid}\n`, { flag: 'wx', mode: 0o600 })
  try {
    const recheck = () => assert.deepEqual(candidate(cwd, expected), build, 'Package checkout changed')
    recheck()
    const { deployLocal } = await import('./manual-local.mjs')
    const inspectBundle = await verifier(cwd)
    const { source, target, product } = build
    const actual = inspectBundle(source)
    if (actual.commit !== target.commit || actual.digest !== target.digest || actual.version !== target.version) {
      throw Error('Staged olumi.app changed')
    }
    console.log(`Verified ${source} | product ${product} | ${target.version} | ${target.commit} | ${target.digest}`)
    await deployLocal({ ...build, check, directories, databases, inspectBundle, recheck })
  } finally {
    if (!check) unlinkSync(guard)
  }
}

if (import.meta.main) {
  process.umask(0o077)
  try { await run(JSON.parse(process.argv[2])) } catch (error) {
    console.error('升级已停止。请保留备份，核实安装及运行状态后再处理。', error.message.split('\n')[0])
    process.exitCode = 1
  }
}
