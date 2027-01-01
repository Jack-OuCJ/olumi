import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const version = '1.1.0-rc.2'
const tag = `dsh-v${version}`
const json = path => JSON.parse(readFileSync(path))
function put(path, bytes) {
  mkdirSync(dirname(path), {recursive: true})
  writeFileSync(path, bytes)
}

// Two real repositories and a product copy, never the developer's checkout.
function fixture(t, conflict = false) {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'olumi-upgrade-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const upstream = join(dir, 'upstream')
  const root = join(dir, 'product')
  const candidate = join(root, `.olumi/upgrade-${version}`)
  const env = {
    PATH: process.env.PATH, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    OLUMI_DSH_SOURCE: upstream, GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
  }
  const git = (cwd, ...args) => execFileSync('git', args, {cwd, env, encoding: 'utf8'}).trimEnd()
  const source = (...args) => git(upstream, ...args)
  const staged = (...args) => git(candidate, ...args)
  const cli = (command, target = version, cwd = root, success = true) => {
    const result = spawnSync(process.execPath, ['scripts/cli.mjs', command, ...(target ? [target] : [])], {cwd, env, encoding: 'utf8'})
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    assert.equal(result.status === 0, success, result.stdout + result.stderr)
    return success ? result.stdout : result.stderr
  }
  mkdirSync(upstream)
  source('init', '-q', '--template=', '-b', 'main')
  put(join(upstream, 'package.json'), JSON.stringify({version:'1.0.0'}))
  put(join(upstream, 'shared file'), 'start\n1\n2\n3\nend\n')
  put(join(upstream, 'obsolete'), 'obsolete\n')
  put(join(upstream, 'binary'), Buffer.from([0, 255]))
  source('add', '.')
  source('commit', '-qm', 'base')
  const commit = source('rev-parse', 'HEAD')
  const baseTree = source('rev-parse', 'HEAD^{tree}')
  put(join(upstream, 'shared file'), 'olumi\n1\n2\n3\nend\n')
  put(join(upstream, 'binary'), Buffer.from([0, 8, 255]))
  source('rm', '-q', 'obsolete')
  source('add', '.')
  const patch = 'engine/patches/workspace.patch'
  put(join(root, patch), source('diff', '--cached', '--binary', '--full-index') + '\n')
  const file = {from: 'modules/workspace/tool', to: 'bin/tool'}
  put(join(root, file.from), 'tool\n')
  put(join(upstream, file.to), 'tool\n')
  source('add', '.')
  const tree = source('write-tree')
  source('restore', '--staged', '--worktree', '.')
  put(join(upstream, 'package.json'), JSON.stringify({version}))
  put(join(upstream, 'shared file'), `${conflict ? 'upstream' : 'start'}\n1\n2\n3\nnew end\n`)
  put(join(upstream, 'new'), 'upstream only\n')
  source('add', '.')
  source('commit', '-qm', 'next')
  source('tag', '-a', tag, '-m', 'annotated release')
  source('tag', 'dsh-v1.1.0')
  const lock = {repository: 'https://github.com/deepseek-ai/deepseek-harness.git', version: '1.0.0', commit, baseTree}
  const map = {files: [file], patches: [{id: 'workspace', patch, files: 3, purpose: 'example', test: 'test', retire: 'when native'}]}
  put(join(root, 'engine/engine.lock.json'), JSON.stringify(lock))
  put(join(root, 'engine/overlay.json'), JSON.stringify(map))
  put(join(root, 'package.json'), JSON.stringify({name: 'olumi', version: '0.1.0'}))
  put(join(root, 'product/product.json'), JSON.stringify({name: 'olumi', version: '0.1.0', build: 1, appId: 'test'}))
  cpSync(new URL('../scripts/', import.meta.url), join(root, 'scripts'), {recursive: true})
  for (const path of ['README.md', 'docs/spec.md', '.gitattributes', '.gitignore', 'LICENSE', 'tests/engine.test.mjs', 'tests/extra.test.mjs', 'scripts/extra.mjs']) put(join(root, path), path)
  chmodSync(join(root, 'scripts/extra.mjs'), 0o755)
  map.support = ['docs/spec.md', 'tests/engine.test.mjs', 'tests/extra.test.mjs',
    ...readdirSync(join(root, 'scripts')).map(name => `scripts/${name}`)]
  put(join(root, 'engine/overlay.json'), JSON.stringify(map))
  return {root, candidate, cli, source, staged, lock, tree, git, env}
}

test('check distinguishes tag object and peeled commit and accepts lightweight releases', t => {
  const {cli, source, root} = fixture(t)
  const release = cli('check')
  assert.ok(release.includes(source('rev-parse', tag)))
  assert.ok(release.includes(source('rev-parse', 'HEAD')))
  assert.ok(cli('check', '1.1.0').includes(source('rev-parse', 'HEAD')))
  for (const name of ['master', '1.1.0-rc.02', '01.1.0', '1.1.0\n']) assert.match(cli('check', name, root, false), /Expected a DSH version/)
})

test('a valid lightweight tag cannot mislabel another DSH version', t => {
  const {cli, root} = fixture(t)
  assert.match(cli('upgrade', '1.1.0', root, false), /Unexpected engine version/)
})

test('upgrade merges from the pinned parent and reports overlaps even for a clean merge', t => {
  const {cli, source, staged, candidate, root, lock, tree, git} = fixture(t)
  const output = cli('upgrade')
  const report = json(join(candidate, '.git/olumi.json'))
  assert.equal(report.tag, source('rev-parse', tag))
  assert.equal(report.commit, source('rev-parse', 'HEAD'))
  assert.equal(report.baseTree, source('rev-parse', 'HEAD^{tree}'))
  assert.equal(staged('rev-parse', 'refs/olumi/tag'), report.tag)
  assert.equal(staged('rev-parse', 'MERGE_HEAD^'), lock.commit)
  assert.equal(staged('show', ':shared file'), 'olumi\n1\n2\n3\nnew end')
  assert.deepEqual(report.modules.workspace.overlaps, ['shared file'])
  assert.deepEqual(report.conflicts, [])
  assert.match(output, /workspace/)
  assert.equal(git(join(root, '.olumi/engine'), 'rev-parse', 'HEAD^{tree}'), tree)
  assert.deepEqual(json(join(root, 'engine/engine.lock.json')), lock)
  assert.match(cli('upgrade', version, root, false), /already exists/)
})

test('an upstream addition colliding with a built-in is attributed to its own plugin', t => {
  const { cli, root, candidate } = fixture(t)
  const overlay = join(root, 'engine/overlay.json')
  const map = json(overlay)
  const from = 'plugins/example/src/client/index.ts'
  put(join(root, from), 'local plugin\n')
  map.files.push({ from, to: 'new' })
  put(overlay, JSON.stringify(map))
  cli('refresh')
  assert.match(cli('upgrade', version, root, false), /Resolve only/)
  const report = json(join(candidate, '.git/olumi.json'))
  assert.deepEqual(report.modules['olumi-example'], { overlaps: ['new'], conflicts: ['new'] })
  assert.match(cli('export', version, root, false), /Resolve and stage/)
})

test('conflicts remain isolated; staged resolutions export only while inputs and release still match', t => {
  const {cli, source, staged, candidate, root, lock} = fixture(t, true)
  assert.match(cli('upgrade', version, root, false), /Resolve only in .*shared file/s)
  const report = json(join(candidate, '.git/olumi.json'))
  assert.deepEqual(report.modules.workspace.conflicts, ['shared file'])
  assert.match(cli('export', version, root, false), /Resolve and stage/)
  staged('add', 'shared file')
  assert.match(cli('export', version, root, false), /conflict markers/)
  put(join(candidate, 'shared file'), 'reviewed\n')
  staged('add', 'shared file')
  put(join(root, 'modules/workspace/tool'), 'changed\n')
  assert.match(cli('export', version, root, false), /Stale candidate/)
  put(join(root, 'modules/workspace/tool'), 'tool\n')
  source('tag', '-fa', tag, '-m', 'new tag, same commit')
  assert.match(cli('export', version, root, false), /Release tag or commit changed/)
  source('update-ref', `refs/tags/${tag}`, report.tag)
  const out = cli('export').match(/Exported isolated candidate: (.+)\. Verify/)[1]
  cli('prepare', null, out)
  assert.equal(readFileSync(join(out, '.olumi/engine/shared file'), 'utf8'), 'reviewed\n')
  assert.deepEqual(json(join(root, 'engine/engine.lock.json')), lock)
})

test('export rejects redirected or tampered metadata, hidden worktree edits and aborted merges', t => {
  const {root, cli, candidate, staged, lock} = fixture(t)
  cli('upgrade')
  const refuse = pattern => assert.match(cli('export', version, root, false), pattern)
  const report = join(candidate, '.git/olumi.json')
  const original = readFileSync(report)
  put(report, JSON.stringify({...json(report), conflicts: ['forged']}))
  refuse(/Invalid candidate/)
  put(report, original)
  renameSync(report, `${report}.bak`)
  symlinkSync(`${report}.bak`, report)
  refuse(/link/)
  renameSync(`${report}.bak`, report)
  const target = staged('rev-parse', 'refs/olumi/target')
  staged('update-ref', 'refs/olumi/target', lock.commit)
  refuse(/Stale candidate|Release tag/)
  staged('update-ref', 'refs/olumi/target', target)
  put(join(candidate, '.git/info/exclude'), 'ignored\n')
  put(join(candidate, 'ignored'), 'hidden\n')
  refuse(/Resolve and stage/)
  rmSync(join(candidate, 'ignored'))
  staged('update-index', '--assume-unchanged', 'bin/tool')
  put(join(candidate, 'bin/tool'), 'hidden\n')
  refuse(/Resolve and stage/)
  staged('update-index', '--no-assume-unchanged', 'bin/tool')
  staged('restore', 'bin/tool')
  put(join(candidate, 'new'), 'not ours\n')
  staged('add', 'new')
  refuse(/Unassigned/)
  staged('merge', '--abort')
  refuse(/merge not in progress/)
  assert.deepEqual(readdirSync(join(root, '.olumi')).filter(name => name.startsWith('export-')), [])
  assert.deepEqual(json(join(root, 'engine/engine.lock.json')), lock)
})

test('a clean export reassembles the staged tree including modes, binary data, deletions and product tooling', t => {
  const {root, cli, candidate, staged, git, source} = fixture(t)
  const privatePaths = ['.env', 'unrelated', 'scripts/.env', 'tests/.olumi/private', 'docs/node_modules/third-party.mjs',
    'docs/private.md', 'scripts/local.mjs', 'tests/private.jsonl']
  for (const path of privatePaths) put(join(root, path), 'secret')
  cli('upgrade')
  chmodSync(join(candidate, 'bin/tool'), 0o755)
  chmodSync(join(candidate, 'shared file'), 0o755)
  staged('add', 'bin/tool', 'shared file')
  const tree = staged('write-tree')
  const out = cli('export').match(/Exported isolated candidate: (.+)\. Verify/)[1]
  for (const path of ['README.md', 'docs/spec.md', 'scripts/extra.mjs', 'tests/extra.test.mjs']) {
    assert.equal(readFileSync(join(out, path), 'utf8'), path)
  }
  for (const path of ['.git', '.olumi', ...privatePaths]) assert.equal(existsSync(join(out, path)), false)
  assert.equal(statSync(join(out, 'scripts/extra.mjs')).mode & 0o111, 0o111)
  assert.equal(statSync(join(out, 'modules/workspace/tool')).mode & 0o111, 0o111)
  assert.equal(json(join(out, 'engine/overlay.json')).files[0].mode, '100755')
  assert.equal(json(join(out, 'engine/engine.lock.json')).commit, source('rev-parse', 'HEAD'))
  assert.equal('tree' in json(join(out, 'engine/engine.lock.json')), false)
  cli('prepare', null, out)
  const engine = join(out, '.olumi/engine')
  assert.equal(git(engine, 'rev-parse', 'HEAD^{tree}'), tree)
  assert.deepEqual(readFileSync(join(engine, 'binary')), Buffer.from([0, 8, 255]))
  assert.equal(existsSync(join(engine, 'obsolete')), false)
})

test('an annotated tag swapped only during fetch cannot publish a candidate even with the same commit', t => {
  const {env, source, cli, candidate, root} = fixture(t)
  const original = source('rev-parse', tag)
  source('tag', '-a', 'other', '-m', 'different tag object')
  // Simulate an A -> B -> A server race. Both advertisements and the peeled
  // commit agree; the second tag object is only visible to the real fetch.
  const shim = join(env.HOME, 'shim/git')
  put(shim, `#!/bin/sh
export PATH="\${PATH#*:}"
case " $* " in
  *" fetch "*" refs/tags/${tag}:"*)
    git -C "\${0%/*}/../upstream" update-ref refs/tags/${tag} refs/tags/other || exit 1
    git "$@" || exit 1
    exec git -C "\${0%/*}/../upstream" update-ref refs/tags/${tag} ${original} ;;
esac
exec git "$@"
`)
  chmodSync(shim, 0o755)
  env.PATH = `${dirname(shim)}:${env.PATH}`
  assert.match(cli('upgrade', version, root, false), /Release tag or commit changed.*Candidate retained/s)
  assert.equal(source('rev-parse', tag), original)
  assert.equal(existsSync(candidate), true)
  assert.match(cli('upgrade', version, root, false), /already exists/)
  assert.match(cli('export', version, root, false), /Invalid candidate|interrupted|ENOENT/)
})

test('export will not race a prepare, trust a stale engine record or follow a link', t => {
  const {cli, root, candidate, staged, git} = fixture(t)
  cli('upgrade')
  const refuse = pattern => assert.match(cli('export', version, root, false), pattern)
  const guard = join(root, '.olumi/prepare.lock')
  put(guard, 'busy')
  refuse(/Busy or interrupted/)
  assert.equal(readFileSync(guard,'utf8'), 'busy')
  rmSync(guard)
  const record = join(root, '.olumi/candidate.json')
  const original = readFileSync(record)
  put(record, JSON.stringify({...json(record), commit:'0'.repeat(40)}))
  refuse(/Stale candidate/)
  put(record, original)
  const engine = join(root, '.olumi/engine')
  git(engine, 'update-index', '--skip-worktree', 'bin/tool')
  put(join(engine, 'bin/tool'), 'hidden\n')
  refuse(/dirty source engine/)
  git(engine, 'update-index', '--no-skip-worktree', 'bin/tool')
  git(engine, 'restore', 'bin/tool')
  symlinkSync(join(root, 'package.json'), join(candidate, '.git/info/attributes'))
  refuse(/link/)
  rmSync(join(candidate, '.git/info/attributes'))
  rmSync(join(candidate, 'bin/tool'))
  symlinkSync(join(root, 'package.json'), join(candidate, 'bin/tool'))
  staged('add', 'bin/tool')
  refuse(/link/)
  rmSync(join(candidate, 'bin/tool'))
  staged('add', '-u')
  const out = cli('export').match(/Exported isolated candidate: (.+)\. Verify/)[1]
  assert.equal(existsSync(join(out, 'modules/workspace/tool')), false)
  assert.deepEqual(json(join(out, 'engine/overlay.json')).files, [])
  cli('prepare', null, out)
})
