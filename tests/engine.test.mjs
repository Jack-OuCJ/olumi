import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { root, safeRelative } from '../scripts/engine.mjs'
import { checkRelease } from '../scripts/upgrade.mjs'

test('reject absolute paths, traversal, metadata and invalid release options', () => {
  for (const name of ['../a','a\\b','/tmp/x','a/.git/index','x\tname','a//b','./a']) assert.throws(() => safeRelative(name))
  for (const name of ['--upload-pack=bad', 'master', '1.2', '0.4.0/1']) assert.throws(() => checkRelease(name))
})

const lockFile = 'engine/engine.lock.json'
const mapFile = 'engine/overlay.json'
const recordFile = '.olumi/candidate.json'
const binary = Buffer.from([0, 255, 13, 10])

// Exercise the real CLI against a disposable product and a tiny, offline upstream.
function fixture(t) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'olumi-assembly-')))
  t.after(() => {
    assert.equal(dirname(temp), realpathSync(tmpdir()))
    assert.match(temp, /\/olumi-assembly-\w{6}$/)
    rmSync(temp, {recursive:true, force:true})
  })
  const source = join(temp, 'upstream')
  const cwd = join(temp, 'product')
  const engine = join(cwd, '.olumi/engine')
  const env = {PATH:process.env.PATH, HOME:temp, GIT_CONFIG_NOSYSTEM:'1', OLUMI_DSH_SOURCE:source}
  const put = (file, data) => {
    mkdirSync(dirname(join(cwd, file)), {recursive:true})
    writeFileSync(join(cwd, file), typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data))
  }
  const read = file => readFileSync(join(cwd, file), 'utf8')
  const json = file => JSON.parse(read(file))
  const git = (args, input, dir = engine) => execFileSync('git', args, {cwd:dir, env, input, encoding:'utf8'}).trim()
  const upstream = (args, input) => git(args, input, source)
  mkdirSync(source)
  upstream(['init', '--bare', '-q'])
  const blob = data => upstream(['hash-object', '-w', '--stdin'], data)
  const pinned = JSON.parse(readFileSync(join(root, lockFile)))
  const baseTree = upstream(['mktree'], [
    `100644 blob ${blob('node_modules/\n')}\t.gitignore`,
    `100644 blob ${blob(JSON.stringify({version:pinned.version}))}\tpackage.json`,
    `100644 blob ${blob('remove me\n')}\told.txt`,
    `100644 blob ${blob('original\n')}\tkeep.txt`,
    '',
  ].join('\n'))
  const commit = upstream(['-c','user.name=test','-c','user.email=test@olumi.invalid','commit-tree',baseTree,'-m','upstream'])
  const lock = {...pinned, commit, baseTree}
  const map = {
    files:[{from:'modules/bin', to:'bin/tool', mode:'100755'}, {from:'modules/data', to:'asset.bin'}],
    patches:[{id:'remove', patch:'engine/patches/remove.patch', files:1}],
  }
  for (const file of ['scripts', 'package.json', 'product/product.json']) cpSync(join(root,file), join(cwd,file), {recursive:true})
  put(lockFile, lock)
  put(mapFile, map)
  put(map.patches[0].patch, 'diff --git a/old.txt b/old.txt\ndeleted file mode 100644\n--- a/old.txt\n+++ /dev/null\n@@ -1 +0,0 @@\n-remove me\n')
  put('modules/bin', '#!/bin/sh\n')
  put('modules/data', binary)
  function cli(command, failure, extraEnv) {
    const result = spawnSync(process.execPath, ['scripts/cli.mjs',command], {cwd,env:{...env,...extraEnv},encoding:'utf8'})
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    if (failure) {
      assert.notEqual(result.status, 0, result.stdout)
      assert.match(result.stderr, failure)
    } else assert.equal(result.status, 0, result.stderr)
    return result.stdout
  }
  return {temp, cwd, engine, env, lock, map, put, read, json, git, cli}
}

test('independent product edits merge without rewriting the upstream lock', t => {
  const {cwd, git, cli, put, json, read} = fixture(t)
  const run = (...args) => git(['-c','user.name=test','-c','user.email=test@olumi.invalid',...args], undefined, cwd)
  const commit = () => {
    run('add','.')
    run('commit','-qm','fixture')
    return run('rev-parse','HEAD')
  }
  put('.gitignore', '.olumi/\n')
  run('init','-q')
  const base = commit()
  const before = read(lockFile)
  put('modules/data', 'a')
  cli('refresh')
  const a = commit()
  const tree = json(recordFile).tree
  run('switch','-q','--detach',base)
  put('modules/bin', 'b')
  cli('refresh')
  const b = commit()
  assert.notEqual(json(recordFile).tree, tree)
  const merged = run('merge-tree','--write-tree',a,b)
  assert.equal(run('diff','--name-only',base,merged), 'modules/bin\nmodules/data')
  assert.equal(read(lockFile), before)
  assert.equal('tree' in json(lockFile), false)
})

test('release verification reproduces a committed tree and rejects stale or ignored inputs', t => {
  const {cwd, env, git, cli, put, json, read} = fixture(t)
  const run = (...args) => git(['-c','user.name=test','-c','user.email=test@olumi.invalid',...args], undefined, cwd)
  put('.gitignore', '.olumi/\n')
  run('init','-q')
  run('add','.')
  run('commit','-qm','fixture')
  const commit = run('rev-parse','HEAD')
  const verify = () => spawnSync(process.execPath, ['--input-type=module','-e', `
    import { requireIntegration } from './scripts/engine.mjs'
    import { readFileSync } from 'node:fs'
    const {commit,tree} = JSON.parse(readFileSync('${recordFile}'))
    requireIntegration(commit, tree, '${commit}')
  `], {cwd,env,encoding:'utf8'})
  cli('prepare')
  const record = json(recordFile)
  const result = verify()
  assert.equal(result.status, 0, result.stderr)
  put('modules/bin', 'different')
  assert.match(verify().stderr, /Stale candidate/)
  cli('prepare')
  assert.match(verify().stderr, /differs from product commit/)
  put('modules/bin', '#!/bin/sh\n')
  cli('prepare')
  assert.deepEqual(json(recordFile), record)
  assert.equal(read('.olumi/engine/bin/tool'), '#!/bin/sh\n')
  put('.gitignore', '.olumi/\nmodules/bin\n')
  run('rm','--cached','modules/bin')
  run('add','.gitignore')
  run('commit','-qm','ignore input')
  assert.equal(run('status','--porcelain'), '')
  const ignored = spawnSync(process.execPath, ['--input-type=module','-e', `
    import { prepare } from './scripts/engine.mjs'
    prepare({productCommit:'${run('rev-parse','HEAD')}'})
  `], {cwd,env,encoding:'utf8'})
  assert.match(ignored.stderr, /differs from product commit/)
})

test('assembly can feed patches and binary plugin sources to Git without streaming stdin', t => {
  const { cli, git, put, temp } = fixture(t)
  const path = join(temp, 'git')
  const native = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  writeFileSync(path, `#!/bin/sh
case " $* " in
  *" apply "*|*" --stdin "*|*" --index-info "*)
    test -f /dev/stdin || { echo 'streamed input not supported' >&2; exit 5; } ;;
esac
exec "${native}" "$@"
`, { mode: 0o755 })
  const data = Buffer.alloc(1024 * 1024, binary)
  put('modules/data', data)
  cli('refresh', undefined, { PATH: `${temp}:${process.env.PATH}` })
  assert.equal(git(['cat-file', '-s', 'HEAD:asset.bin']), String(data.length))
})

test('refresh records an executable, binary, deletion and pinned parent; prepare reuses the clean checkout', t => {
  const {cli, git, engine, lock, json, put} = fixture(t)
  cli('refresh')
  const record = json(recordFile)
  assert.equal(git(['rev-parse','HEAD^']), lock.commit)
  assert.equal(git(['rev-parse','HEAD']), record.commit)
  assert.equal(git(['rev-parse','HEAD^{tree}']), record.tree)
  assert.deepEqual(json(lockFile), lock)
  assert.equal(record.engine, lock.commit)
  assert.equal(record.engineVersion, lock.version)
  assert.deepEqual(record.product, json('product/product.json'))
  assert.match(git(['ls-tree','HEAD','bin/tool']), /^100755 /)
  assert.match(git(['ls-tree','HEAD','asset.bin']), /^100644 /)
  assert.equal(existsSync(join(engine,'old.txt')), false)
  assert.deepEqual(readFileSync(join(engine,'asset.bin')), binary)
  const inode = statSync(join(engine,'bin/tool')).ino
  put('.olumi/engine/node_modules/cache', 'keep')
  cli('prepare')
  assert.deepEqual(json(recordFile), record)
  assert.equal(statSync(join(engine,'bin/tool')).ino, inode)
  assert.equal(readFileSync(join(engine,'node_modules/cache'),'utf8'), 'keep')
  assert.equal(git(['status','--porcelain']), '')
  const sibling = git(['-c','user.name=test','-c','user.email=test@olumi.invalid',
    'commit-tree',lock.baseTree,'-p',lock.commit,'-m','unchanged release'])
  assert.equal(git(['merge-tree','--write-tree','HEAD',sibling]), record.tree)
})

test('prepare accepts only local absolute upstream overrides and ignores inherited Git identity and config', t => {
  const {cli, git, cwd, put} = fixture(t)
  cli('refresh', /Invalid .*source/i, {OLUMI_DSH_SOURCE:'--upload-pack=bogus'})
  put('global.config', '[user]\n  name = other\n[core]\n  hooksPath = /dev/null\n')
  cli('refresh', null, {GIT_CONFIG_GLOBAL:join(cwd,'global.config'), GIT_AUTHOR_NAME:'other',
    GIT_INDEX_FILE:join(cwd,'outside.index'), EMAIL:'real@example.invalid'})
  assert.equal(git(['show','-s','--format=%an <%ae>']), 'olumi <build@olumi.invalid>')
  assert.equal(existsSync(join(cwd,'outside.index')), false)
})

test('an interrupted or concurrent operation blocks refresh until its lock is set aside', t => {
  const {cli, cwd, engine, read, put} = fixture(t)
  const before = read(lockFile)
  const guard = '.olumi/prepare.lock'
  put(guard, 'interrupted')
  cli('refresh', /prepare\.lock/)
  assert.equal(read(guard), 'interrupted')
  assert.equal(read(lockFile), before)
  assert.equal(existsSync(engine), false)
  renameSync(join(cwd, guard), join(cwd, 'saved.lock'))
  cli('refresh')
  assert.equal(existsSync(join(cwd,guard)), false)
})

test('refresh rejects a duplicate source or destination, including parents and deleted upstream files', t => {
  const {cli, map, put, read} = fixture(t)
  const before = read(lockFile)
  put('other', 'other')
  for (const [from,to] of [['modules/data','other'], ['other','asset.bin'], ['other','ASSET.bin'],
    ['other','bin'], ['other','bin/tool/child'], ['other','keep.txt/child'], ['other','old.txt']]) {
    put(mapFile, {...map, files:[...map.files, {from,to}]})
    cli('refresh', /Duplicate|upstream-owned/)
    assert.equal(read(lockFile), before)
  }
  put(mapFile, {...map, files:[{...map.files[0],mode:'120000'}]})
  cli('refresh', /Invalid overlay mode/)
})

test('patch groups must be distinct and change exactly the declared upstream files', t => {
  const {cli, map, put, read} = fixture(t)
  const first = map.patches[0]
  const second = {...first, patch:'engine/patches/second.patch'}
  put(second.patch, 'diff --git a/keep.txt b/keep.txt\n--- a/keep.txt\n+++ b/keep.txt\n@@ -1 +1 @@\n-original\n+changed\n')
  put(mapFile, {...map, patches:[first,second]})
  cli('refresh', /Duplicate patch/)
  put(mapFile, {...map, patches:[{...first,files:2}]})
  cli('refresh', /Wrong patch length/)
  put(second.patch, read(first.patch))
  put(mapFile, {...map, patches:[first,{...second,id:'other'}]})
  cli('refresh', /repeated patch target/)
  put(second.patch, 'diff --git a/keep.txt b/keep.txt\n--- a/keep.txt\n+++ b/keep.txt\n@@ -1 +1 @@\n-original\n+original\n')
  cli('refresh', /Unchanged patch target/)
})

test('refresh cannot follow a linked lock, source, state directory, or candidate record', t => {
  const {cli, cwd, temp, map, put, read} = fixture(t)
  const outside = join(temp,'outside')
  const before = read(lockFile)
  renameSync(join(cwd,lockFile), outside)
  symlinkSync(outside, join(cwd,lockFile))
  cli('refresh', /link/)
  assert.equal(readFileSync(outside,'utf8'), before)
  renameSync(outside, join(cwd,lockFile))
  symlinkSync(temp, join(cwd,'.olumi'))
  cli('refresh', /redirected state/)
  assert.equal(existsSync(join(temp,'engine')), false)
  renameSync(join(cwd,'.olumi'), join(cwd,'saved-link'))
  symlinkSync(join(cwd,lockFile), join(cwd,'modules/linked'))
  put(mapFile, {...map, files:[{from:'modules/linked',to:'new'}]})
  cli('refresh', /link/)
  put(mapFile, map)
  symlinkSync(join(cwd,lockFile), join(cwd,recordFile))
  cli('refresh', /link/)
  assert.equal(read(lockFile), before)
})

test('a mismatched base ref, foreign HEAD or interrupted index cannot be adopted as a clean engine', t => {
  const {cli, cwd, engine, put, read, json, git, lock} = fixture(t)
  cli('refresh')
  const record = json(recordFile)
  const base = '.olumi/engine/.git/refs/olumi/base'
  put(base, record.commit+'\n')
  cli('prepare', /base/i)
  assert.equal(read(base).trim(), record.commit)
  put(base, lock.commit+'\n')
  const foreign = git(['-c','user.name=other','-c','user.email=test@olumi.invalid','commit-tree',record.tree,'-m','unrelated'])
  const head = '.olumi/engine/.git/HEAD'
  put(head, foreign+'\n')
  cli('refresh', /checkout|HEAD/)
  assert.equal(read(head).trim(), foreign)
  put(head, record.commit+'\n')
  renameSync(join(engine,'.git/index'), join(cwd,'saved.index'))
  cli('refresh', /index/i)
  assert.equal(existsSync(join(engine,'.git/index')), false)
  assert.deepEqual(json(recordFile), record)
  renameSync(join(cwd,'saved.index'), join(engine,'.git/index'))
  cli('prepare')
})

test('a failed assembly leaves HEAD, index and lock intact; prepare accepts product edits', t => {
  const {cli, map, put, git, read, json} = fixture(t)
  cli('refresh')
  const before = read(lockFile)
  const record = json(recordFile)
  put('modules/bin', 'edited')
  const original = read(map.patches[0].patch)
  put(map.patches[0].patch, original.replace('remove me','incorrect'))
  cli('refresh', /patch (failed|does not apply)/)
  put(map.patches[0].patch, original)
  assert.equal(read(lockFile), before)
  assert.deepEqual(json(recordFile), record)
  assert.equal(git(['rev-parse','HEAD']), record.commit)
  assert.equal(git(['write-tree']), record.tree)
  assert.equal(git(['status','--porcelain']), '')
  cli('prepare')
  assert.notEqual(json(recordFile).tree, record.tree)
  assert.equal(read(lockFile), before)
  assert.equal(read('.olumi/engine/bin/tool'), 'edited')
  cli('prepare')
})

test('local changes, including index flags hiding edits, block refresh without overwriting work', t => {
  const {cli, git, put, read, json} = fixture(t)
  cli('refresh')
  const record = json(recordFile)
  put('modules/bin', 'new product')
  put('.olumi/engine/keep.txt', 'local')
  cli('refresh', /Local engine changes/)
  git(['update-index','--assume-unchanged','keep.txt'])
  cli('refresh', /Local engine changes/)
  assert.equal(read('.olumi/engine/keep.txt'), 'local')
  assert.equal(git(['rev-parse','HEAD']), record.commit)
  assert.deepEqual(json(recordFile), record)
})

test('refresh does not publish mislabeled engine versions or incorrect upstream trees', t => {
  const {cli, put, lock, cwd, engine} = fixture(t)
  put(lockFile, {...lock,baseTree:lock.commit})
  cli('refresh', /Unexpected upstream tree/)
  assert.equal(existsSync(engine), false)
  put(lockFile, {...lock,version:'99.99.99'})
  cli('refresh', /engine version/i)
  assert.equal(existsSync(join(cwd,recordFile)), false)
  put(lockFile, lock)
  cli('refresh')
})

test('refresh cannot overwrite a competing lock edit after loading the product', t => {
  const {cli, put, lock, json, cwd} = fixture(t)
  const changed = {...lock, version:'9.8.7'}
  put('edit.mjs', [
    "import './scripts/engine.mjs'",
    "import {writeFileSync} from 'node:fs'",
    `writeFileSync('${lockFile}', JSON.stringify(${JSON.stringify(changed)}))`,
  ].join('\n'))
  cli('refresh', /changed during assembly/, {NODE_OPTIONS:'--import=./edit.mjs'})
  assert.deepEqual(json(lockFile), changed)
  assert.equal(existsSync(join(cwd,recordFile)), false)
})

test('only regular product inputs may be mapped; manifests cannot own their own output', t => {
  const {cli, put, map, read} = fixture(t)
  const before = read(lockFile)
  for (const [from,to,error] of [[lockFile,'extra',/Duplicate/], ['missing','extra',/ENOENT/],
    ['../outside','extra',/Invalid overlay path/], ['modules/bin','.git/config',/Invalid overlay path/]]) {
    put(mapFile, {...map, files:[{from,to}]})
    cli('refresh', error)
    assert.equal(read(lockFile), before)
  }
})

test('a malformed empty manifest cannot refresh the lock to an unmodified upstream', t => {
  const {cli, put, read} = fixture(t)
  const before = read(lockFile)
  put(mapFile, {patches:'', files:''})
  cli('refresh', /Invalid overlay/)
  assert.equal(read(lockFile), before)
})
