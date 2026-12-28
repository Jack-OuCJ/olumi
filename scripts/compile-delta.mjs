import { lstatSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { builtins, engine, git, state } from './engine.mjs'

const modules = 'packages/client/modules'
const sidebar = 'packages/client/ui-sidebar'
const remotes = 'packages/api/remotes'
const dynamic = new Set(['ui-workspace', 'ui-conversation', ...builtins.map(id => `olumi-${id}`)])
const projected = new Set(['packages/api/settings-controller', 'packages/subagent/subagent'])
const loaders = new Set([...projected, 'packages/fs/olumi-search', 'packages/subagent/tool-subagent'])

// Source-only edits can retain native code even when they need a full JS build.
export function sourcePackage(path) {
  const match = /^(packages\/([\w-]+)\/([\w-]+))\/src\/((?:[\w-]+\/)*[\w-]+\.tsx?)$/.exec(path)
  if (!match) return
  const [, pkg, group, name, source] = match
  if (group === 'client' && dynamic.has(name)) {
    // Each product plugin's tsdown config emits both the Node and browser entries.
    const product = name.startsWith('olumi-')
    return { pkg, face: product || source.startsWith('client/') ? 'client' : 'both' }
  }
  if (loaders.has(pkg)) return { pkg, face: 'host' }
}

// A previous commit may have introduced another consumer of the inlined build
// revision. Inspect the entire verified index, not just this commit's diff.
function revisionSources() {
  try {
    return git(['grep', '--cached', '-lzF', 'DSH_CLIENT_COMMIT_HASH', '--', 'packages/*/*/src/*']).split('\0').filter(Boolean)
  } catch (error) {
    if (error.status === 1) return []
    throw error
  }
}

function output(name) {
  const file = join(engine, name)
  const stat = lstatSync(file)
  if (!stat.isFile() || !stat.size || stat.nlink !== 1 || realpathSync(file) !== file) throw Error(`Invalid build output: ${name}`)
  return file
}

// The engine's record hashes the files it finds, not the ones a filter omitted.
// The caller separately binds that record to HEAD and verifies the complete digest.
function checkBundles(client, host) {
  for (const pkg of new Set([...client, ...host])) {
    output(`${pkg}/lib/index.js`)
    output(`${pkg}/lib/types/index.js`)
    if (client.has(pkg)) {
      output(`${pkg}/lib/types/client/index.js`)
      output(`${pkg}/lib/client.js`)
      output(`${pkg}/lib/client.js.map`)
    }
    if (projected.has(pkg)) {
      output(`${pkg}/lib/typert.host.js`)
      output(`${pkg}/lib/typert.remote-client.js`)
    }
  }
  if (host.has('packages/subagent/tool-subagent')) output('packages/subagent/tool-subagent/lib/model-selection-settings.js')
  const record = JSON.parse(readFileSync(output('.dsh-build/client-build-environment.json')))
  const commit = record.environment.DSH_CLIENT_COMMIT_HASH
  for (const file of [`${modules}/lib/index.js`, `${sidebar}/lib/client.js`]) {
    if (!/^[a-f0-9]{7}$/.test(commit) || !readFileSync(output(file)).includes(commit)) throw Error(`Missing build commit: ${file}`)
  }
}

// The caller holds the assembly lock, has verified the previous outputs and supplies
// only tracked modifications. A miss leaves them intact; failures after selection throw.
export function compileDelta({ changed, env, run, profileArgs }) {
  if (!changed.length || profileArgs[0] !== '--profile' || profileArgs[1] !== 'local') return false
  const { files } = JSON.parse(readFileSync(new URL('../engine/overlay.json', import.meta.url)))
  const mapped = new Set(files.filter(({ from }) => /^(modules|plugins)\//.test(from)).map(({ to }) => to))
  const client = new Set([modules, sidebar])
  const host = new Set()
  const extra = revisionSources().filter(path => !path.startsWith(`${modules}/`) && !path.startsWith(`${sidebar}/`))
  for (const path of [...changed, ...extra]) {
    const member = sourcePackage(path)
    if (!member || !mapped.has(path) || member.face === 'both') return false
    if (member.face === 'client') client.add(member.pkg)
    else host.add(member.pkg)
  }
  // The Remote browser assembly inlines these packages' generated /remote
  // exports. Its Node entry belongs to hostPhase, so rebuild both together.
  if ([...host].some(pkg => projected.has(pkg))) {
    host.add(remotes)
    client.add(remotes)
  }

  // tsdown uses clean:false. Starting each selected package without lib also
  // invalidates both TS faces, independently of source and build-info timestamps.
  const dirs = ['apps/web/dist', ...Array.from(new Set([...client, ...host]), pkg => `${pkg}/lib`)]
  if (git(['ls-files', '--', ...dirs])) throw Error('Tracked files in incremental build output')
  const outputs = dirs.map(dir => join(engine, dir))
  for (const output of outputs) {
    const stat = lstatSync(output, { throwIfNoEntry: false })
    if (!stat) return false
    if (!stat.isDirectory() || realpathSync(output) !== output) throw Error(`Invalid build output: ${output}`)
  }
  const previous = mkdtempDisposableSync(join(state, 'previous-compile-'))
  const native = env.OLUMI_REUSE_NATIVE
  try {
    for (const [i, output] of outputs.entries()) renameSync(output, join(previous.path, String(i)))
    env.OLUMI_REUSE_NATIVE = '1'
    env.OLUMI_CLIENT_BUNDLES = [...client].join(',')
    if (host.size) {
      env.OLUMI_HOST_BUNDLES = [...host].join(',')
      console.log(`rebuild: typert, host ${env.OLUMI_HOST_BUNDLES}`)
    }
    console.log(`rebuild: client ${env.OLUMI_CLIENT_BUNDLES}, web`)
    run('run', 'build:artifacts', ...profileArgs)
    checkBundles(client, host)
    return true
  } finally {
    if (native === undefined) delete env.OLUMI_REUSE_NATIVE
    else env.OLUMI_REUSE_NATIVE = native
    delete env.OLUMI_CLIENT_BUNDLES
    delete env.OLUMI_HOST_BUNDLES
    previous.remove()
  }
}
