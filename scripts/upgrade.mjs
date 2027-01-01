import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { assemble, engine, git, hiddenOrUnmerged, lock, requireCheckout, requireIntegration, root, source, state, safeRelative, withPrepareLock } from './engine.mjs'

const releasePattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?$/
function versionName(target) {
  if (typeof target !== 'string' || !releasePattern.test(target)) throw Error('Expected a DSH version such as 0.4.0-rc.1')
  return target
}
function releases(target) {
  const ref = `refs/tags/dsh-v${target === undefined ? '*' : versionName(target)}`
  const result = git(['ls-remote','--tags','--sort=version:refname','--',source,ref,`${ref}^{}`],{cwd:root})
  const refs = new Map()
  for (const line of result.split('\n').filter(Boolean)) {
    const [sha, name] = line.split('\t')
    if (!/^[0-9a-f]{40}$/.test(sha) || !name || refs.has(name)) throw Error('Invalid release advertisement')
    refs.set(name, sha)
  }
  const matches = []
  for (const [name, tag] of refs) {
    if (!name.startsWith('refs/tags/dsh-v') || !releasePattern.test(name.slice('refs/tags/dsh-v'.length))) continue
    if (target === undefined || name === ref) matches.push({name, tag, commit:refs.get(`${name}^{}`) ?? tag})
  }
  if (!matches.length) throw Error(`No release matching ${ref}`)
  return matches
}
export function checkRelease(target) {
  const matches = releases(target)
  for (const {tag, name, commit} of matches.slice(-8)) {
    console.log(`${tag}\t${name}`)
    if (tag !== commit) console.log(`${commit}\t${name}^{}`)
  }
  return matches[0].tag
}
function writeJson(path, data) { writeFileSync(path,JSON.stringify(data,null,2)+'\n',{flag:'wx'}) }

const entries = result => result.split('\0').filter(Boolean)
function regular(path) {
  const info = lstatSync(path)
  if (realpathSync(path) !== path || !info.isFile() || info.nlink !== 1) throw Error(`Invalid file or link: ${path}`)
  return info
}
function inputs() {
  const overlay = join(root,'engine/overlay.json')
  regular(overlay)
  const map = JSON.parse(readFileSync(overlay))
  const generated = new Set(['engine/engine.lock.json','engine/overlay.json',
    ...map.files.map(item => item.from), ...map.patches.map(item => item.patch)])
  const files = new Set([...generated,'product/product.json','package.json','LICENSE','.gitignore','.gitattributes','README.md'])
  // Exported snapshots have no Git index. Use the same explicit allowlist in both forms.
  if (!Array.isArray(map.support)) throw Error('Missing export support files')
  for (const name of map.support) {
    if (!/^(?:scripts|tests|docs)\//.test(safeRelative(name)) || files.has(name) ||
        name.split('/').some(part => part.startsWith('.') || part === 'node_modules')) {
      throw Error(`Invalid export support file: ${name}`)
    }
    files.add(name)
  }
  const hash = createHash('sha256')
  const support = new Map()
  for (const name of [...files].sort()) {
    if (name.split('/').some(part => /^\.olumi$/i.test(part))) throw Error(`Invalid product input: ${name}`)
    const path = join(root,safeRelative(name))
    const {mode,size} = regular(path)
    const content = readFileSync(path)
    hash.update(JSON.stringify([name,mode,size])).update(content)
    if (!generated.has(name)) support.set(name,{content,mode:mode & 0o777})
  }
  return {map, support, digest:hash.digest('hex')}
}
function patchPaths(run, patch) {
  return entries(run(['apply','--numstat','-z',join(root,safeRelative(patch))])).map(line => safeRelative(line.split('\t')[2]))
}
function impact(run, map, baseTree, conflicts) {
  const changed = new Set(entries(run(['diff','--no-renames','--name-only','-z',lock.baseTree,baseTree])))
  const owners = new Map()
  for (const {id, patch} of map.patches) for (const path of patchPaths(run, patch)) owners.set(path,id)
  for (const {from, to} of map.files) {
    const [area, module] = from.split('/')
    const owner = area === 'modules' ? module : area
    owners.set(to, area === 'plugins' ? `olumi-${module}` : owner)
  }
  const overlaps = [...changed].filter(path => owners.has(path))
  const modules = Object.create(null)
  for (const path of new Set([...overlaps,...conflicts])) {
    const id = owners.get(path) ?? 'unassigned'
    const group = modules[id] ??= {overlaps:[], conflicts:[]}
    if (changed.has(path) && owners.has(path)) group.overlaps.push(path)
    if (conflicts.includes(path)) group.conflicts.push(path)
  }
  return {upstreamChanges:changed.size, overlaps, conflicts, modules}
}

function assertRelease(run, {version, tag, commit}) {
  const [remote] = releases(version)
  if (remote.tag !== tag || remote.commit !== commit || run(['rev-parse','refs/olumi/tag']).trim() !== tag ||
      run(['rev-parse','refs/olumi/tag^{commit}']).trim() !== commit || run(['rev-parse','refs/olumi/target']).trim() !== commit) {
    throw Error('Release tag or commit changed')
  }
  if (run(['ls-tree',lock.commit,'--','package.json']) || run(['ls-tree',commit,'--','package.json'])) {
    const pkg = JSON.parse(run(['show',`${commit}:package.json`]))
    if (pkg.version !== version) throw Error(`Unexpected engine version: ${pkg.version} (expected ${version})`)
  }
}

// The two release trees may be shallow. Give the target a synthetic parent
// for Git's three-way merge; the candidate lock always uses the real tag SHA.
export function upgrade(target, record) {
  const version = versionName(target)
  const cwd = join(state,`upgrade-${version}`)
  if (existsSync(cwd)) throw Error(`Candidate already exists: ${cwd}. Inspect it before continuing.`)
  requireIntegration(record.commit,record.tree)
  const {map, digest} = inputs()
  const [{name,tag,commit}] = releases(version)
  mkdirSync(cwd, {mode:0o700})
  try {
    mergeCandidate(cwd,record,map,{version,name,tag,commit,digest})
  } catch (error) {
    throw Error(`${error.message}\nCandidate retained at ${cwd}. Product lock unchanged.`, {cause:error})
  }
}

function mergeCandidate(cwd,record,map,{version,name,tag,commit,digest}) {
  const run = args => git(args,{cwd})
  run(['init','-q','-b','candidate'])
  const identity = ['-c','user.name=olumi','-c','user.email=build@olumi.invalid']
  run(['fetch','--no-tags','--update-shallow','--',engine,record.commit])
  run(['switch','--quiet','--detach',record.commit])
  run(['fetch','--no-tags','--depth=1','--',source,`${name}:refs/olumi/tag`])
  run(['update-ref','refs/olumi/target','FETCH_HEAD^{commit}'])
  assertRelease(run, {version, tag, commit})
  const baseTree = run(['rev-parse',`${commit}^{tree}`]).trim()
  const incoming = run([...identity,'commit-tree',baseTree,'-p',lock.commit,'-m',`DSH ${version} snapshot`]).trim()
  let conflicts = []
  try {
    run([...identity,'merge','--no-ff','--no-commit',incoming])
  } catch (error) {
    conflicts = entries(run(['diff','--name-only','-z','--diff-filter=U']))
    if (error.status !== 1 || !conflicts.length) throw error
  }
  const report = impact(run,map,baseTree,conflicts)
  const manifest = {version,tag,commit,baseTree,sourceTree:record.tree,sourceCommit:record.commit,incoming,digest,...report}
  const path = join(cwd,'.git/olumi.json')
  writeJson(path,manifest)
  // Only a finished merge (including a reported conflict) has a receipt.
  writeFileSync(join(cwd,'.git/olumi.ready'),receipt(join(cwd,'.git')),{flag:'wx'})
  console.log(`DSH ${version} ${commit}: ${report.upstreamChanges} changes, ${report.overlaps.length} overlaps, ${conflicts.length} conflicts. Report: ${path}`)
  for (const [id, group] of Object.entries(report.modules)) console.log(`${id}: ${group.overlaps.length} overlaps, ${group.conflicts.length} conflicts`)
  if (conflicts.length) throw Error(`Resolve only in ${cwd}, stage resolutions, then run engine:export ${version}:\n${conflicts.join('\n')}`)
  console.log(`Candidate staged in ${cwd}; review before export. Product lock unchanged.`)
}

function receipt(dir) {
  const hash = createHash('sha256')
  for (const name of ['config','olumi.json']) {
    const path = join(dir,name)
    regular(path)
    hash.update(readFileSync(path))
  }
  return hash.digest('hex')
}

function stagedTree(run) {
  if (hiddenOrUnmerged(run) || run(['diff','--name-only','-z']) || run(['ls-files','--others','-z'])) {
    throw Error('Resolve and stage all changes before exporting')
  }
  return run(['write-tree']).trim()
}

function exportPlan(run, map, commit, tree) {
  const raw = entries(run(['diff','--raw','-z','--no-abbrev','--no-renames',commit,tree]))
  const changes = new Map()
  for (let i = 0; i < raw.length; i += 2) {
    const [,mode,,blob,status] = raw[i].split(' ')
    const path = safeRelative(raw[i+1])
    if (!['100644','100755','000000'].includes(mode)) throw Error(`Unsupported mode or link: ${path}`)
    changes.set(path,{mode,blob,status})
  }
  const paths = new Map()
  for (const {id,patch} of map.patches) {
    const names = patchPaths(run,patch).filter(p => ['M','D'].includes(changes.get(p)?.status))
    paths.set(id,names)
    for (const path of names) changes.delete(path)
  }
  map.patches = map.patches.filter(p => paths.get(p.id).length)
  const upstream = new Set(entries(run(['ls-tree','-r','-z','--name-only',commit])))
  const blobs = new Map()
  map.files = map.files.filter(file => {
    const change = changes.get(file.to)
    if (!change && !upstream.has(file.to)) return false // staged removal of a product-only file
    if (change?.status !== 'A') throw Error(`Review module ownership: ${file.to}`)
    if (change.mode !== '100644' || file.mode) file.mode = change.mode
    blobs.set(file.from,change)
    changes.delete(file.to)
    return true
  })
  if (changes.size) throw Error(`Unassigned paths require review: ${[...changes.keys()].join(', ')}`)
  return {paths, blobs}
}

export function exportCandidate(target) {
  const version = versionName(target)
  // Observe, never repair or refresh, a stale checkout or its source record.
  return withPrepareLock(() => exportStaged(version))
}

function exportStaged(version) {
  const cwd = join(state,`upgrade-${version}`)
  const run = (args,encoding) => git(args,{cwd,encoding})
  const dir = requireCheckout(cwd,{merging:true})
  const ready = join(dir,'olumi.ready')
  regular(ready)
  if (readFileSync(ready,'utf8') !== receipt(dir)) throw Error('Invalid candidate receipt or metadata')
  const meta = JSON.parse(readFileSync(join(dir,'olumi.json')))
  if (!existsSync(join(dir,'MERGE_HEAD'))) throw Error('Candidate merge not in progress')
  for (const name of ['MERGE_HEAD','refs/olumi/tag','refs/olumi/target']) regular(join(dir,name))
  const {map, digest, support} = inputs()
  if (meta.version !== version || meta.digest !== digest || readFileSync(join(dir,'HEAD'),'utf8').trim() !== meta.sourceCommit ||
      readFileSync(join(dir,'MERGE_HEAD'),'utf8').trim() !== meta.incoming ||
      run(['rev-parse','HEAD^{tree}','HEAD^','MERGE_HEAD^','MERGE_HEAD^{tree}','refs/olumi/target^{tree}']).trim() !==
        [meta.sourceTree,lock.commit,lock.commit,meta.baseTree,meta.baseTree].join('\n')) throw Error('Stale candidate')
  const tree = stagedTree(run)
  if (meta.conflicts.length) {
    const resolutions = run(['--literal-pathspecs','diff','--no-ext-diff','--no-textconv','--unified=0',meta.commit,tree,'--',...meta.conflicts])
    if (/^\+(?:<{7,}|>{7,})(?: |$)/m.test(resolutions)) throw Error('Resolve conflict markers before exporting')
  }
  requireIntegration(meta.sourceCommit,meta.sourceTree)
  assertRelease(run,meta)
  if (run(['ls-tree',meta.commit,'--','package.json']) && JSON.parse(run(['show',`${tree}:package.json`])).version !== version) {
    throw Error('Unexpected engine version in staged tree')
  }
  const {paths, blobs} = exportPlan(run,map,meta.commit,tree)
  const out = mkdtempSync(join(state,`export-${version}-`))
  const put = (file,content,mode = 0o644) => {
    const path = join(out,safeRelative(file))
    mkdirSync(dirname(path),{recursive:true})
    writeFileSync(path,content,{flag:'wx'})
    chmodSync(path,mode)
  }
  for (const [name,{content,mode}] of support) put(name,content,mode)
  for (const [from,{mode,blob}] of blobs) put(from,run(['cat-file','blob',blob],'buffer'),mode === '100755' ? 0o755 : 0o644)
  for (const patch of map.patches) {
    const list = paths.get(patch.id)
    patch.files = list.length
    put(patch.patch,run(['--literal-pathspecs','diff','--no-renames','--no-ext-diff','--no-textconv','--full-index','--binary',meta.commit,tree,'--',...list],'buffer'))
  }
  writeJson(join(out,'engine/overlay.json'),map)
  if (assemble(map, new Map(), {cwd, directory:out, base:meta}) !== tree) {
    throw Error(`Export does not reproduce staged tree: ${out}`)
  }
  if (digest !== inputs().digest || tree !== stagedTree(run)) throw Error(`Stale candidate. Incomplete export: ${out}`)
  writeJson(join(out,'engine/engine.lock.json'),{...lock,version,commit:meta.commit,baseTree:meta.baseTree})
  console.log(`Expected staged tree: ${tree}`)
  console.log(`Exported isolated candidate: ${out}. Verify it before updating the product repository.`)
  return out
}
