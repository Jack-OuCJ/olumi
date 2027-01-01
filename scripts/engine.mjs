import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, mkdtempDisposableSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { isDeepStrictEqual } from 'node:util'
import { downloadEnvironment } from './downloads.mjs'

export const root = fileURLToPath(new URL('../', import.meta.url))
export const state = join(root, '.olumi')
export const engine = join(state, 'engine')
const manifests = new Map()
export const lock = JSON.parse(readInput('engine/engine.lock.json', manifests))
export const product = JSON.parse(readInput('product/product.json', manifests))
const overlay = JSON.parse(readInput('engine/overlay.json', manifests))
// Only explicitly mapped product packages can be selected by the build CLI.
export const builtins = (Array.isArray(overlay?.files) ? overlay.files : []).flatMap(({from, to}) => {
  const id = /^plugins\/([a-z][a-z0-9-]*)\/package\.json$/.exec(from)?.[1]
  return id && to === `packages/client/olumi-${id}/package.json` ? [id] : []
})
const manifest = JSON.parse(readInput('package.json', manifests))
const candidatePath = join(state,'candidate.json')
export const source = process.env.OLUMI_DSH_SOURCE || lock.repository
if (process.env.OLUMI_DSH_SOURCE ? !isAbsolute(source) || /[\x00-\x1f]/.test(source)
  : source !== 'https://github.com/deepseek-ai/deepseek-harness.git') throw Error('Invalid DSH source')

// Do not inherit a caller's Git directory, index, credentials or user-wide filters.
const gitEnv = {
  PATH: process.env.PATH, HOME: '/dev/null', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0',
  GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_NO_REPLACE_OBJECTS: '1',
  GIT_ALLOW_PROTOCOL: 'file:https', GIT_ATTR_NOSYSTEM: '1',
}

export function git(args, {cwd = engine, stdin = 'ignore', env, encoding = 'utf8'} = {}) {
  return execFileSync('git', ['-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',
    '-c','credential.helper=','-c','core.fileMode=true',...args],
  {cwd, stdio: [stdin, 'pipe', 'pipe'], env: {...gitEnv, ...env}, encoding, maxBuffer: 64 * 1024 * 1024})
}
export const rev = ref => git(['rev-parse', '--verify', ref]).trim()
function ensureState() {
  mkdirSync(state, {recursive:true, mode:0o700})
  if (realpathSync(state) !== state) throw Error(`Refusing redirected state: ${state}`)
}
const metadata = join(engine, '.git')
const baseRef = 'refs/olumi/base'
const exists = file => !!lstatSync(file, {throwIfNoEntry:false})

function fetchBase() {
  const cwd = mkdtempSync(join(state, 'fetch-'))
  const run = args => git(args, {cwd}).trim()
  try {
    run(['init', '-q', '-b', 'integration'])
    git(['fetch', '--no-tags', '--depth=1', '--', source, lock.commit], {
      cwd, env: isAbsolute(source) ? {} : downloadEnvironment(),
    })
    if (run(['rev-parse','FETCH_HEAD^{commit}']) !== lock.commit) throw Error('Unexpected upstream commit')
    if (run(['rev-parse','FETCH_HEAD^{tree}']) !== lock.baseTree) throw Error('Unexpected upstream tree')
    run(['update-ref',baseRef,lock.commit])
    renameSync(cwd, engine)
  } catch (error) {
    throw Error(`Cannot initialize engine; inspect ${cwd}: ${error.message}`)
  }
}

export function ensureBase() {
  if ('tree' in lock) throw Error('Unexpected product tree in upstream lock')
  for (const key of ['commit','baseTree']) {
    if (typeof lock[key] !== 'string' || !/^[0-9a-f]{40}$/.test(lock[key])) throw Error(`Invalid pinned ${key}`)
  }
  ensureState()
  if (!exists(engine)) fetchBase()
  requireBase({initial:true})
}

// Validation is read-only. Only prepare may bootstrap a checkout without an index;
// only the export workspace may contain a pending merge.
export function requireCheckout(cwd, {initial = false, merging = false} = {}) {
  const dir = join(cwd,'.git')
  if (realpathSync(cwd) !== cwd || !exists(dir) || !lstatSync(dir).isDirectory()) throw Error(`Invalid checkout or link: ${cwd}`)
  if (readdirSync(dir,{recursive:true,withFileTypes:true}).some(entry => entry.isSymbolicLink())) throw Error(`Unexpected link in ${dir}`)
  for (const name of ['config','HEAD','index']) regularFile(join(dir,name), initial && name === 'index')
  const blocked = ['index.lock','HEAD.lock','config.lock','commondir','objects/info/alternates','info/grafts',
    'rebase-apply','rebase-merge','sequencer','CHERRY_PICK_HEAD','REVERT_HEAD']
  if (!merging) blocked.push('MERGE_HEAD')
  for (const name of blocked) {
    if (exists(join(dir,name))) throw Error(`Interrupted or redirected checkout: ${cwd} (${name})`)
  }
  if (git(['rev-parse','--show-toplevel','--absolute-git-dir'],{cwd}).trim() !== `${cwd}\n${dir}`) {
    throw Error(`Expected standalone checkout: ${cwd}`)
  }
  return dir
}

function requireBase(options) {
  requireCheckout(engine, options)
  if (rev(baseRef) !== lock.commit || rev(`${lock.commit}^{tree}`) !== lock.baseTree) {
    throw Error(`Wrong engine base; inspect ${engine} and move it aside before retrying`)
  }
}

function checkoutRecord() {
  const head = readFileSync(join(metadata,'HEAD'), 'utf8').trim()
  if (!regularFile(join(metadata,'index'), true)) {
    if (head === 'ref: refs/heads/integration' && readdirSync(engine).length === 1) return null
    throw Error(`Missing index; inspect interrupted checkout in ${engine}`)
  }
  if (!regularFile(candidatePath, true)) throw Error(`Unrecognized checkout: missing ${candidatePath}`)
  const previous = JSON.parse(readFileSync(candidatePath))
  if (previous.commit !== head || previous.engine !== lock.commit ||
    git(['show','-s','--format=%H %T %P','HEAD']).trim() !== `${head} ${previous.tree} ${lock.commit}`) {
    throw Error(`Stale candidate: unexpected engine HEAD; inspect ${engine} and ${candidatePath} before retrying`)
  }
  return previous
}

// Git status alone honors assume-unchanged and skip-worktree.
export const hiddenOrUnmerged = run => run(['ls-files','-v','-z']).split('\0').some(line => line && !line.startsWith('H '))
export function dirtyCheckout(run) {
  return hiddenOrUnmerged(run) || !!run(['--no-optional-locks','status','--porcelain','--untracked-files=normal','--ignore-submodules=none'])
}
export function requireClean() {
  if (dirtyCheckout(git)) throw Error(`Local engine changes detected. Save them in ${engine} before rebuilding.`)
}

// Rebuild the index from inputs, never from a candidate or build receipt.
export function requireIntegration(commit, tree = rev('HEAD^{tree}'), productCommit) {
  requireBase()
  const expected = {product, engine:lock.commit, engineVersion:lock.version, tree, commit}
  const snapshot = new Map(manifests)
  if (!isDeepStrictEqual(checkoutRecord(), expected) || dirtyCheckout(git) || assemble(overlay, snapshot) !== tree) {
    throw Error('Stale candidate or dirty source engine')
  }
  if (productCommit) {
    requireCommittedInputs(productCommit, snapshot)
    verifyCommittedTree(productCommit, tree)
  }
  checkInputs(snapshot)
  return expected
}

// A separate checkout, index and object database: no candidate, generated
// files or cached integration objects participate in the second assembly.
function verifyCommittedTree(commit, tree) {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'olumi-release-'))
  try {
    const dir = realpathSync(temp.path)
    const directory = join(dir, 'product'), cwd = join(dir, 'engine')
    mkdirSync(directory); mkdirSync(cwd)
    const options = { cwd: root, env: { GIT_INDEX_FILE: join(dir, 'index') } }
    git(['read-tree', commit], options)
    git(['checkout-index', '--all', `--prefix=${directory}/`], options)
    const base = JSON.parse(readFileSync(join(directory, 'engine/engine.lock.json')))
    const map = JSON.parse(readFileSync(join(directory, 'engine/overlay.json')))
    if (!isDeepStrictEqual(base, lock)) throw Error('Committed engine lock changed')
    git(['init', '-q'], { cwd })
    git(['fetch', '--quiet', '--no-tags', '--depth=1', '--', engine, base.commit], { cwd })
    if (git(['rev-parse', 'FETCH_HEAD', 'FETCH_HEAD^{tree}'], { cwd }).trim() !== `${base.commit}\n${base.baseTree}` ||
        assemble(map, new Map(), { cwd, directory, base }) !== tree) throw Error('Independent release assembly differs')
  } finally { temp.remove() }
}

// A clean status alone does not cover ignored files or checkout filters.
function requireCommittedInputs(commit, snapshot) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw Error('Invalid product commit')
  const entries = git(['ls-tree','-rz',commit], {cwd:root}).split('\0').filter(Boolean)
  const blobs = new Map(entries.map(entry => {
    const tab = entry.indexOf('\t')
    return [join(root, entry.slice(tab + 1)), entry.slice(0, tab)]
  }))
  for (const [file, bytes] of snapshot) {
    const id = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
    if (![`100644 blob ${id}`, `100755 blob ${id}`].includes(blobs.get(file))) {
      throw Error(`Assembly input differs from product commit: ${file}`)
    }
  }
}

export function safeRelative(path) {
  if (typeof path !== 'string' || /[\\:\x00-\x1f\x7f]/.test(path) ||
    path.split('/').some(s => !s || /[. ]$/.test(s) || /^(\.git|git~1|\.olumi)$/i.test(s))) {
    throw Error(`Invalid overlay path: ${path}`)
  }
  return path
}
function regularFile(file, optional = false) {
  const stat = lstatSync(file, {throwIfNoEntry:!optional})
  if (stat && (!stat.isFile() || stat.nlink !== 1 || realpathSync(file) !== file)) throw Error(`Unexpected link or non-file: ${file}`)
  return stat
}
function readInput(path, snapshot, directory = root) {
  const file = join(directory, safeRelative(path))
  regularFile(file)
  const bytes = readFileSync(file)
  snapshot.set(file, bytes)
  return bytes
}

function checkInputs(snapshot) {
  for (const [file, bytes] of snapshot) {
    regularFile(file)
    if (!readFileSync(file).equals(bytes)) throw Error(`Input changed during assembly: ${file}`)
  }
}

function writeJson(file, data) {
  regularFile(file, true)
  const temp = `${file}.${process.pid}.tmp`
  const bytes = Buffer.from(JSON.stringify(data,null,2)+'\n')
  writeFileSync(temp, bytes, {flag:'wx'})
  renameSync(temp, file)
  return bytes
}

const pathKey = name => name.normalize('NFC').toLowerCase()

// Reserve upstream names even after deletion. Git's index alone can silently
// replace a file with a directory (and vice versa) when adding a second owner.
function ownership(paths) {
  const files = new Set()
  const directories = new Set()
  function reserve(path) {
    const key = pathKey(path)
    if (directories.has(key) || files.has(key)) throw Error(`Duplicate or upstream-owned path: ${path}`)
    for (let dir = dirname(key); dir !== '.'; dir = dirname(dir)) {
      if (files.has(dir)) throw Error(`Duplicate or upstream-owned parent: ${path}`)
      directories.add(dir)
    }
    files.add(key)
  }
  for (const path of paths) reserve(path)
  return reserve
}

function applyPatches(patches, take, run, destinations, baseCommit) {
  const ids = new Set()
  const expected = new Set()
  for (const {patch, id, files} of patches) {
    if (typeof id !== 'string' || !id.trim() || ids.has(id)) throw Error(`Duplicate patch or missing id: ${id}`)
    ids.add(id)
    const data = take(patch)
    const names = run(['apply','--numstat','-z'], data).split('\0').filter(Boolean).map(line => line.split('\t')[2])
    if (names.length !== files || !files) throw Error(`Wrong patch length: ${id}`)
    for (const path of names) {
      if (!destinations.has(safeRelative(path)) || expected.has(path)) throw Error(`Unknown or repeated patch target: ${path}`)
      expected.add(path)
    }
    run(['apply','--cached','--whitespace=nowarn'], data)
  }
  // Check the actual index, not just the names reported in patch headers.
  const raw = run(['diff','--cached','--raw','--no-renames','-z',baseCommit,'--']).split('\0')
  for (let i = 0; i < raw.length - 1; i += 2) {
    const path = raw[i + 1]
    if (!expected.delete(path) || !/^:100(644|755) (100(644|755)|000000) .* [MD]$/.test(raw[i])) {
      throw Error(`Unexpected patch path or mode: ${path}`)
    }
  }
  if (expected.size) throw Error(`Unchanged patch target: ${expected.values().next().value}`)
}

// Build in a temporary index. A broken patch must never leave half a checkout.
export function assemble(map = overlay, snapshot = new Map(), {cwd = engine, directory = root, base = lock} = {}) {
  if (!Array.isArray(map?.files) || !Array.isArray(map?.patches)) throw Error('Invalid overlay: expected files and patches arrays')
  const dir = mkdtempSync(join(tmpdir(), 'olumi-index-'))
  const env = {GIT_INDEX_FILE: join(dir, 'index')}
  // Use the captured bytes, not a second read of the source. A regular file
  // gives each synchronous Git child a definite EOF even for large overlays.
  const run = (args, input) => {
    if (input === undefined) return git(args, {cwd, env})
    const file = join(dir, 'input')
    writeFileSync(file, input, {flag:'wx', mode:0o600})
    const stdin = openSync(file, 'r')
    try { return git(args, {cwd, env, stdin}) } finally {
      closeSync(stdin)
      unlinkSync(file)
    }
  }
  try {
    run(['read-tree', base.commit])
    const destinations = new Set(run(['ls-files','-z']).split('\0').filter(Boolean))
    const reserve = ownership(destinations)
    const inputs = new Set([...manifests.keys()].map(file => pathKey(relative(root, file))))
    function take(path) {
      const key = pathKey(safeRelative(path))
      if (inputs.has(key)) throw Error(`Duplicate overlay input: ${path}`)
      inputs.add(key)
      return readInput(path, snapshot, directory)
    }
    applyPatches(map.patches, take, run, destinations, base.commit)
    let index = ''
    for (const {from,to,mode = '100644'} of map.files) {
      if (mode !== '100644' && mode !== '100755') throw Error(`Invalid overlay mode: ${to}`)
      reserve(safeRelative(to))
      const blob = run(['hash-object','-w','--stdin'], take(from)).trim()
      index += `${mode} ${blob}\t${to}\0`
    }
    run(['update-index','-z','--index-info'],index)
    if (destinations.has('package.json')) {
      for (const ref of [base.commit, '']) {
        const {version} = JSON.parse(run(['show', `${ref}:package.json`]))
        if (!base.version || version !== base.version) throw Error(`Unexpected engine version: ${version}`)
      }
    }
    return run(['write-tree']).trim()
  } finally {
    if (dirname(dir) === resolve(tmpdir()) && /^olumi-index-[a-zA-Z0-9]{6}$/.test(basename(dir))) rmSync(dir,{recursive:true,force:true})
  }
}

export function commitTree(tree, parent, subject) {
  const date = git(['show','-s','--format=%cI',parent]).trim()
  return git(['-c','user.name=olumi','-c','user.email=build@olumi.invalid','commit-tree',tree,'-p',parent,'-m',subject],{env:{GIT_AUTHOR_DATE:date,GIT_COMMITTER_DATE:date}}).trim()
}
// The synchronous callback holds the lock through build, upgrade or export.
export function withPrepareLock(callback) {
  ensureState()
  const guard = join(state,'prepare.lock')
  try {
    writeFileSync(guard, `${process.pid}\n`, {flag:'wx'})
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    throw Error(`Busy or interrupted operation. Check the owner before moving ${guard} aside.`)
  }
  try {
    return callback()
  } finally {
    unlinkSync(guard)
  }
}

export function prepare({productCommit, onPrepared} = {}) {
  return withPrepareLock(() => {
    const record = prepareCheckout(productCommit)
    onPrepared?.(record)
    return record
  })
}

function prepareCheckout(productCommit) {
  const snapshot = new Map(manifests)
  if (manifest.version !== product.version) throw Error('Product versions differ')
  regularFile(candidatePath, true)
  ensureBase()
  const head = checkoutRecord()?.commit
  if (head) requireClean()
  const tree = assemble(overlay, snapshot)
  if (productCommit) requireCommittedInputs(productCommit, snapshot)
  const commit = commitTree(tree, lock.commit, `${product.name} ${product.version}+${product.build} / DSH ${lock.version}`)
  if (head !== commit) {
    if (head !== checkoutRecord()?.commit) throw Error('Engine changed during assembly')
    if (head) requireClean()
    checkInputs(snapshot)
    git(['switch','--quiet','--detach','--no-overwrite-ignore',commit])
  }
  if (rev('HEAD') !== commit || rev('HEAD^{tree}') !== tree) throw Error('Integrated checkout mismatch')
  requireClean()
  checkInputs(snapshot)
  const record = {product, engine:lock.commit, engineVersion:lock.version, tree, commit}
  writeJson(candidatePath, record)
  console.log(`${product.name} ${product.version}+${product.build} | DSH ${lock.version} | ${tree} | ${commit}`)
  return record
}
