// End-to-end fixtures run inside the real shipped preset composition.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, rename, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function exercise(t, { home, create, child, invoke, call }) {
  const dir = join(home, 'code')
  await mkdir(dir)
  const agent = await create(t, dir)
  const run = (tool, args) => invoke(agent, tool, args)
  const write = (name, text) => writeFile(join(dir, name), text)
  await t.test('source order, exact bodies, pattern errors and UTF-16 pagination', async () => {
    for (const ext of ['tsx', 'jsx', 'ts', 'js', 'py']) {
      const py = ext === 'py'
      const path = `sample.${ext}`
      const source = py ? 'class A:\n    def save(self):\n        return "A"\nclass B:\n    def save(self):\n        return "B"\n# a.save()\n"b.save()"; "😀中文"; B().save()\n'
        : `class A { save() { return "A" } }\nclass B { save() { return "B" } }\n// a.save()\n"b.save()"; "😀中文"; new B().save()\n${ext.endsWith('x') ? 'const el = <div />' : ''}`
      await write(path, source)
      const outline = await run('code_outline', { file_path: path })
      assert.deepEqual(outline.results.slice(0, 4).map(d => d.qualifiedName), ['A', 'A.save', 'B', 'B.save'], JSON.stringify(outline))
      assert.ok(outline.results.every(d => !d.body))
      const ambiguous = await run('code_symbol', { path, name: 'save', include_body: true })
      assert.equal(ambiguous.status, 'ambiguous')
      assert.ok(ambiguous.results.every(d => !d.body))
      const found = await run('ast_grep', { path, language: ext, pattern: '$X.save($$$ARGS)' })
      assert.equal(found.results.length, 1, JSON.stringify(found))
      const loc = found.results[0]
      assert.equal(loc.column, source.split('\n')[loc.line - 1].indexOf(py ? 'B()' : 'new B()') + 1)
      const pick = await run('code_symbol', { path, name: 'B.save', include_body: true })
      assert.equal(pick.results[0].body, py ? 'def save(self):\n        return "B"' : 'save() { return "B" }')
    }
    const params = { path: 'sample.ts', language: 'ts' }
    assert.equal((await run('ast_grep', { ...params, pattern: 'missing()' })).status, 'no_results')
    assert.equal((await run('ast_grep', { ...params, pattern: 'f(' })).status, 'invalid_pattern')
    assert.equal((await run('ast_grep', { ...params, language: 'unknown', pattern: 'f()' })).status, 'unsupported')
    const body = `function huge() {\n${'  // 😀中文\n'.repeat(4000)}}`
    await write('long.ts', `${body}\nfunction outside() {}`)
    let restored = '', offset = 0
    do {
      const page = await run('code_symbol', { path: 'long.ts', name: 'huge', include_body: true, body_offset: offset })
      assert.ok(Buffer.byteLength(JSON.stringify(page)) <= 16384)
      assert.equal(page.truncated, page.next_body_offset !== undefined)
      restored += page.results[0].body
      offset = page.next_body_offset
      if (offset) assert.equal(offset, restored.length)
    } while (offset)
    assert.equal(restored, body)
  })

  for (const ext of ['ts', 'js', 'py']) {
    await t.test(`${ext}: definitions, alias references and fresh diagnostics`, async () => {
      const py = ext === 'py'
      await mkdir(join(dir, ext, '.git'), { recursive: true })
      const def = py ? 'def save(x: int) -> int:\n    return x' : 'export function save(x) { return x }'
      const impl = `${ext}/lib.${ext}`, main = `${ext}/main.${ext}`
      await write(impl, `${def}\n`)
      const body = py ? 'from lib import save as store\nstore(1)\n' : 'import {save as store} from "./lib"\nstore(1)\n'
      const bad = py ? 'bad: int = "x"' : ext === 'js' ? '/** @type {number} */\nlet bad = "x"' : 'let bad: number = "x"'
      await write(main, body + bad)
      const position = { file_path: main, line: 2, column: 1 }
      const found = await run('code_symbol', { ...position, include_body: true })
      assert.equal(found.results[0]?.body, def, JSON.stringify(found))
      const refs = await run('code_references', position)
      assert.ok(refs.results.some(r => r.kind === 'definition' && r.path === impl), JSON.stringify(refs))
      assert.ok(refs.results.some(r => r.kind === 'reference' && r.path === main && r.line === 2), JSON.stringify(refs))
      const diagnostics = () => run('code_diagnostics', { file_path: main })
      const errors = await diagnostics()
      assert.ok(errors.results.some(d => d.severity === 'error' && d.message && d.source && d.line >= 3), JSON.stringify(errors))
      assert.deepEqual((await run('code_diagnostics', { file_path: main, end_line: 2 })).results, [])
      await write(main, body)
      const clean = await diagnostics()
      assert.equal(clean.status, 'ok')
      assert.deepEqual(clean.results, [])
      if (py) assert.equal((await run('code_references', { ...position, mode: 'implementations' })).status, 'unsupported')
      if (ext === 'js') {
        const implementation = await run('code_references', { ...position, mode: 'implementations' })
        assert.ok(implementation.results.some(r => r.kind === 'implementation' && r.path === impl), JSON.stringify(implementation))
      }
      if (ext === 'ts') {
        await write('ts/contract.ts', 'interface I { run(): void }\nclass C implements I { run() {} }')
        const implementations = await run('code_references', { file_path: 'ts/contract.ts', line: 1, column: 15, mode: 'implementations' })
        assert.ok(implementations.results.some(r => r.line === 2 && r.kind === 'implementation'), JSON.stringify(implementations))
      }
    })
  }

  await t.test('same commit, two worktrees, merged cold start and dirty dependency invalidation', async t => {
    const left = join(dir, 'left'), right = join(dir, 'right')
    await mkdir(left)
    const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: left, env: {
      PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    } })
    git('init', '-q', '-b', 'first')
    const source = n => `export function answer() { return ${n} }`
    await write('left/lib.ts', source(0))
    await write('left/main.ts', 'import {answer} from "./lib"\nanswer()')
    git('add', '.')
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'fixture')
    git('worktree', 'add', '-q', '--detach', right, 'HEAD')
    await write('left/lib.ts', source(1))
    await write('right/lib.ts', source(2))
    const delegated = await child(t, agent)
    const query = (who, side) => invoke(who, 'code_symbol', { file_path: `${side}/main.ts`, line: 2, column: 1, include_body: true })
    const workers = []
    const started = worker => { if (worker.threadName === 'olumi-analysis') workers.push(worker) }
    process.on('worker', started)
    t.after(() => process.off('worker', started))
    const results = await Promise.all([query(agent, 'left'), query(delegated, 'left'), query(delegated, 'right')])
    assert.deepEqual(results.map(r => r.results[0]?.body), [source(1), source(1), source(2)], JSON.stringify(results))
    assert.equal(workers.length, 2)
    git('switch', '-qc', 'second')
    await write('left/lib.ts', source(3))
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qam', 'branch edit')
    assert.equal((await query(agent, 'left')).results[0].body, source(3))
    git('switch', '-q', 'first')
    assert.equal((await query(agent, 'left')).results[0].body, source(0))
    await rename(join(left, 'lib.ts'), join(left, 'renamed.ts'))
    assert.deepEqual((await query(agent, 'left')).results, [])
    await write('left/main.ts', 'import {answer} from "./renamed"\nanswer()')
    assert.equal((await query(agent, 'left')).results[0].path, 'left/renamed.ts')
    await write('left/tsconfig.json', '{invalid')
    assert.equal((await query(agent, 'left')).status, 'not_ready')
    await unlink(join(left, 'tsconfig.json'))
    await unlink(join(left, 'renamed.ts'))
    assert.deepEqual((await query(agent, 'left')).results, [])
  })

  await t.test('ignore changes, inaccessible dependencies and outbound links', async () => {
    await write('ts/extra.ts', 'import {save} from "./lib"\nsave(2)')
    const refs = () => run('code_references', { file_path: 'ts/lib.ts', line: 1, column: 17 })
    assert.ok((await refs()).results.some(hit => hit.path === 'ts/extra.ts'))
    await write('.dshignore', 'ts/extra.ts\n')
    assert.ok(!(await refs()).results.some(hit => hit.path === 'ts/extra.ts'))
    assert.equal((await run('ast_grep', { language: 'ts', path: 'ts/extra.ts', pattern: 'save($X)' })).results.length, 1)
    await writeFile(join(home, 'outside.ts'), 'export const PRIVATE_SENTINEL = 123')
    await symlink(join(home, 'outside.ts'), join(dir, 'ts/link.ts'))
    await write('ts/access.ts', 'import * as dependency from "./link"\ndependency')
    for (const file_path of ['../outside.ts', 'ts/link.ts']) {
      const denied = await run('code_outline', { file_path })
      assert.equal(denied.status, 'unavailable')
      assert.doesNotMatch(JSON.stringify(denied), /PRIVATE_SENTINEL|outside\.ts/u)
    }
    for (const value of [await run('code_diagnostics', { file_path: 'ts/access.ts' }),
      await run('code_symbol', { file_path: 'ts/access.ts', line: 2, column: 1, include_body: true })]) {
      assert.doesNotMatch(JSON.stringify(value), /PRIVATE_SENTINEL|outside\.ts/u)
    }
    const controller = new AbortController()
    const cancelled = call(agent, 'code_outline', { file_path: 'long.ts' }, controller.signal)
    controller.abort()
    const result = await cancelled
    assert.ok(result.isError || result.value.status === 'cancelled')
    assert.ok((await run('glob', { pattern: 'long.ts' })).paths.includes('long.ts'))
  })
}
