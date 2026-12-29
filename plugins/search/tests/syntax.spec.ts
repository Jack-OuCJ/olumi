import assert from 'node:assert/strict'
import { it } from 'vitest'
import { declarations, matches } from '../src/syntax.ts'

it('uses UTF-16 identifier positions but slices only the selected nested declaration', () => {
  const method = 'save(x: string) { function 内() {} return x }'
  const text = `/*😀*/ export class 甲 { ${method} }\r\nclass B { save() {} }`
  const items = declarations('a.ts', text)
  assert.deepEqual(items.map(d => d.qualifiedName), ['甲', '甲.save', '甲.save.内', 'B', 'B.save'])
  const saved = items[1]!
  assert.deepEqual([saved.kind, saved.depth, saved.container, saved.signature], ['method', 1, '甲', 'save(x: string)'])
  assert.deepEqual([saved.line, saved.column, saved.endLine, saved.endColumn], [1, 25, 1, 69])
  assert.equal(text.slice(saved.start, saved.end), method)
  assert.equal(text.slice(items[0]!.start, items[0]!.end), `export class 甲 { ${method} }`)
  assert.equal(items[4]!.line, 2)
})

it('preserves decorators and excludes Python siblings even after a long nested body', () => {
  const method = `@staticmethod\r\n    async def 保存():\r\n        def inner(): pass\r\n${'        pass\r\n'.repeat(500)}        return inner()`
  const text = `class A:\r\n    ${method}\r\n\r\n其他 = 1\r\n`
  const items = declarations('lib.py', text)
  assert.deepEqual(items.map(d => d.qualifiedName), ['A', 'A.保存', 'A.保存.inner', '其他'])
  const saved = items[1]!
  assert.equal(text.slice(saved.start, saved.end), method)
  assert.deepEqual([saved.line, saved.column, saved.endLine, saved.kind, saved.signature], [3, 15, 505, 'method', 'async def 保存():'])
  assert.equal(items[2]!.kind, 'function')
})

it('separates sibling declarators and hides JSX and initializer bodies from signatures', () => {
  for (const ext of ['jsx', 'tsx']) {
    const view = 'View = () => <b>hidden</b>'
    const text = `const x = 1, ${view}, y = 2; export const obj = { save() { return x } }`
    const items = declarations(`a.${ext}`, text)
    assert.deepEqual(items.map(d => d.qualifiedName), ['x', 'View', 'y', 'obj', 'obj.save'])
    assert.equal(text.slice(items[1]!.start, items[1]!.end), view)
    assert.equal(items[1]!.kind, 'function')
    assert.equal(items[1]!.signature, 'View = () =>')
    assert.equal(items[3]!.signature, 'const obj')
  }
})

it('keeps private methods and commented sibling bindings distinct and skips spread references', () => {
  const text = 'class 𐐀 { #save() {} } const x = 1, /* note */ y = { ...other, save() {} };'
  const items = declarations('a.js', text)
  assert.deepEqual(items.map(d => d.qualifiedName), ['𐐀', '𐐀.#save', 'x', 'y', 'y.save'])
  assert.equal(text.slice(items[3]!.start, items[3]!.end), 'y = { ...other, save() {} }')
})

it('matches actual calls including JSX escapes, not comments, strings, JSX text or different receivers', () => {
  for (const ext of ['js', 'ts', 'jsx', 'tsx', 'py']) {
    const path = `index.${ext}`
    const text = `"a.save(1)"; ${ext === 'py' ? '#' : '//'} b.save(2)\n"😀"; obj.save( 1 + 2 )\nsave(3)`
    assert.deepEqual(matches(path, text, '$X.save($Y)'), [{ path, line: 2, column: 7, endLine: 2, endColumn: 24 }])
    assert.deepEqual(matches(path, text, 'obj.save(1 - 2)'), [])
    if (ext.endsWith('x')) assert.equal(matches(path, '<b>save(1){save(2)}</b>', 'save($X)').length, 1)
  }
})

it('matches zero or more arguments and enforces repeated captures', () => {
  for (const path of ['a.mts', 'a.cts', 'a.cjs', 'a.mjs', 'a.pyi']) {
    const text = 'f()\nf(a)\nf(a, b)\nf(a, g(a,b), a,)\nf(a,a)\nf("$X")'
    assert.deepEqual(matches(path, text, 'f($$$ARGS)').map(m => m.line), [1, 2, 3, 4, 5, 6])
    assert.deepEqual(matches(path, text, 'f($X, $$$ARGS, $X)').map(m => m.line), [4, 5])
    assert.deepEqual(matches(path, text, 'f($X, $X)').map(m => m.line), [5])
    assert.deepEqual(matches(path, text, 'f("$X")').map(m => m.line), [6])
  }
})

it('distinguishes pattern errors from no matches and rejects malformed source calls', () => {
  for (const path of ['index.py', 'index.tsx']) {
    for (const pattern of ['', 'save(', 'a()\nb()', '$$$ARGS', 'f($$$A,$$$B)', 'f($$A)', 'f($$$A + 1)']) {
      assert.throws(() => matches(path, '', pattern), SyntaxError, pattern)
    }
    assert.deepEqual(matches(path, 'save(1', 'save($$$ARGS)'), [])
  }
  assert.throws(() => matches('index.rb', '', 'save()'), RangeError)
})
