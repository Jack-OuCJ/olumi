import assert from 'node:assert/strict'
import { it } from 'vitest'
import type { Backend, Files, Query } from '../src/protocol.ts'
import { createBackend } from '../src/typescript.ts'

async function query(backend: Backend, files: Files, action: Query['action'], path: string, line = 1, column = 1) {
  const answer = await backend.query(files, { action, path, line, column }, new AbortController().signal)
  assert.equal(answer.status, 'ok', answer.reason)
  return answer.hits
}

it('resolves a renamed import and the correct same-named method at a UTF-16 column', async () => {
  const backend = createBackend()
  const files = new Map([
    ['store.ts', 'export class A { save() {} }\nexport class B { save() {} }'],
    ['main.ts', 'import { B as Store } from "./store"\r\n"😀中"; new Store().save()'],
  ])
  try {
    assert.deepEqual(await query(backend, files, 'definition', 'main.ts', 2, 20), [
      { kind: 'definition', path: 'store.ts', line: 2, column: 18, endLine: 2, endColumn: 22 },
    ])
  } finally {
    await backend.dispose()
  }
})

it('separates declarations, references and implementations from unrelated names', async () => {
  const backend = createBackend()
  const files = new Map([
    ['store.ts', 'export interface Store { save(): void }\nexport class FileStore implements Store { save() {} }'],
    ['main.ts', 'import { FileStore as Local } from "./store"\nnew Local().save()\nclass Foreign { save() {} }\nnew Foreign().save()'],
    ['types.ts', 'import { Store as Alias } from "./store"\nlet store: Alias'],
  ])
  try {
    const refs = await query(backend, files, 'references', 'main.ts', 2, 13)
    assert.ok(refs.some(hit => hit.kind === 'definition' && hit.path === 'store.ts' && hit.line === 2))
    assert.deepEqual(refs.filter(hit => hit.path === 'main.ts'), [
      { kind: 'reference', path: 'main.ts', line: 2, column: 13, endLine: 2, endColumn: 17 },
    ])
    const aliases = await query(backend, files, 'references', 'store.ts', 2, 14)
    assert.ok(aliases.some(hit => hit.kind === 'reference' && hit.path === 'main.ts' && hit.line === 2 && hit.column === 5))
    assert.deepEqual(await query(backend, files, 'implementations', 'store.ts', 1, 26), [
      { kind: 'implementation', path: 'store.ts', line: 2, column: 43, endLine: 2, endColumn: 47 },
    ])
    assert.deepEqual(await query(backend, files, 'implementations', 'types.ts', 2, 12), [
      { kind: 'implementation', path: 'store.ts', line: 2, column: 14, endLine: 2, endColumn: 23 },
    ])
  } finally {
    await backend.dispose()
  }
})

it('checks JS and JSX against TSX signatures and bundled libraries, scoped to one file', async () => {
  const backend = createBackend()
  const files = new Map([
    ['view.tsx', 'export function View(props: { n: number }) { return <div>{props.n}</div> }'],
    ['main.jsx', 'import { View as Item } from "./view"\nconst list = [1].map(n => <Item n={n} />)'],
    ['bad.js', 'import { View } from "./view"\nView({ n: "bad" })'],
    ['syntax.js', 'const x = ;'],
  ])
  try {
    assert.deepEqual(await query(backend, files, 'diagnostics', 'main.jsx'), [])
    const [error] = await query(backend, files, 'diagnostics', 'bad.js')
    assert.deepEqual(error, {
      path: 'bad.js', line: 2, column: 8, endLine: 2, endColumn: 9, kind: 'diagnostic', severity: 'error',
      source: 'typescript', code: 2322, message: "Type 'string' is not assignable to type 'number'.",
    })
    assert.equal((await query(backend, files, 'diagnostics', 'syntax.js'))[0]?.code, 1109)
    assert.equal((await query(backend, files, 'definition', 'main.jsx', 2, 28))[0]?.path, 'view.tsx')
  } finally {
    await backend.dispose()
  }
})

it('follows a JS alias use back to the definition and consumers using different aliases', async () => {
  const backend = createBackend()
  const files = new Map([
    ['mod.js', 'export function func() {}'],
    ['main.js', 'import { func as call } from "./mod"\ncall()'],
    ['other.js', 'import { func as run } from "./mod"\nrun()'],
  ])
  try {
    const refs = await query(backend, files, 'references', 'main.js', 2, 1)
    assert.ok(refs.some(hit => hit.kind === 'definition' && hit.path === 'mod.js' && hit.column === 17))
    assert.ok(refs.some(hit => hit.kind === 'reference' && hit.path === 'main.js' && hit.line === 2))
    assert.ok(refs.some(hit => hit.kind === 'reference' && hit.path === 'other.js' && hit.line === 2))
  } finally {
    await backend.dispose()
  }
})

it('invalidates dependent diagnostics and references on edit, removal, rename and restoration', async () => {
  const backend = createBackend()
  const other = createBackend()
  const main = 'import { n } from "./lib"\nconst value: number = n'
  const files = new Map([['main.ts', main], ['lib.ts', 'export const n = "x"']])
  const diagnostics = (service = backend) => query(service, files, 'diagnostics', 'main.ts')
  try {
    assert.equal((await diagnostics())[0]?.code, 2322)
    files.set('lib.ts', 'export const n = 42')
    assert.deepEqual(await diagnostics(), [])
    files.set('main.ts', 'export const n = 0')
    assert.deepEqual((await query(backend, files, 'references', 'lib.ts', 1, 14)).map(hit => hit.path), ['lib.ts'])
    files.set('main.ts', main)
    files.delete('lib.ts')
    files.set('renamed.ts', 'export const n = 1')
    assert.equal((await diagnostics())[0]?.code, 2307)
    files.set('main.ts', main.replace('./lib', './renamed'))
    assert.equal((await query(backend, files, 'definition', 'main.ts', 2, 23))[0]?.path, 'renamed.ts')
    files.set('main.ts', main)
    files.set('lib.ts', 'export const n = false')
    assert.equal((await diagnostics(other))[0]?.code, 2322)
    files.set('lib.ts', 'export const n = 2')
    assert.deepEqual(await diagnostics(), [])
  } finally {
    await backend.dispose()
    await other.dispose()
  }
})

it('applies JSONC, inherited paths and project membership without consulting host paths', async () => {
  const backend = createBackend()
  const config = (path: string) => JSON.stringify({ compilerOptions: { paths: { '@/*': [`${path}/*`] } } })
  const files = new Map([
    ['tsconfig.json', '{ // local config\n "extends": "./tsconfig.base", "include": ["src"], "exclude": ["src/generated"], }'],
    ['tsconfig.base.json', config('./a')],
    ['src/generated/ignore.ts', 'const bad: number = false'],
    ['src/main.ts', 'import { n } from "@/lib"\nconst x: number = n'],
    ['a/lib.ts', 'export const n = false'],
    ['b/lib.ts', 'export const n = 1'],
  ])
  try {
    assert.equal((await query(backend, files, 'diagnostics', 'src/main.ts'))[0]?.code, 2322)
    files.set('tsconfig.base.json', config('./b'))
    assert.deepEqual(await query(backend, files, 'diagnostics', 'src/main.ts'), [])
    const check = (path: string) => backend.query(files, { path, line: 1, column: 1, action: 'diagnostics' }, new AbortController().signal)
    assert.equal((await check('src/generated/ignore.ts')).status, 'not_ready')
    files.set('tsconfig.json', '{ "extends": "/private/hidden/tsconfig.json" }')
    const answer = await check('src/main.ts')
    assert.equal(answer.status, 'not_ready')
    assert.doesNotMatch(JSON.stringify(answer), /hidden/u)
    files.set('tsconfig.json', '{ broken')
    assert.equal((await check('src/main.ts')).status, 'not_ready')
    files.delete('tsconfig.json')
    files.set('jsconfig.json', '{ "compilerOptions": { "strictNullChecks": true, "checkJs": true } }')
    files.set('main.js', '/** @type {number} */\nconst n = null')
    assert.equal((await query(backend, files, 'diagnostics', 'main.js'))[0]?.code, 2322)
  } finally {
    await backend.dispose()
  }
})

it('keeps missing dependencies, virtual libraries and project plugins outside returned locations and messages', async () => {
  const backend = createBackend()
  const files = new Map([
    ['tsconfig.json', '{ "compilerOptions": { "plugins": [{ "name": "./blocked/plugin" }] } }'],
    ['main.ts', 'import { value } from "/private/blocked/path"\nvalue();\n[1].map(x => x)'],
  ])
  try {
    const diagnostics = await query(backend, files, 'diagnostics', 'main.ts')
    assert.equal(diagnostics[0]?.code, 2307)
    assert.doesNotMatch(JSON.stringify(diagnostics), /private|blocked/u)
    const definition = (line: number, column: number) => backend.query(files,
      { action: 'definition', path: 'main.ts', line, column }, new AbortController().signal)
    assert.deepEqual((await definition(2, 1)).hits, [])
    assert.deepEqual((await definition(3, 5)).hits, [])
    assert.equal((await definition(1, 100)).status, 'failed')
  } finally {
    await backend.dispose()
  }
})

it('drops aborted queries without poisoning the next snapshot and releases the service on disposal', async () => {
  const backend = createBackend()
  const controller = new AbortController()
  const q: Query = { action: 'diagnostics', path: 'main.ts', line: 1, column: 1 }
  const files = new Map([['main.ts', 'const x = 1']])
  class AbortedSnapshot extends Map<string, string> {
    override [Symbol.iterator]() {
      controller.abort()
      return super[Symbol.iterator]()
    }
  }
  try {
    await assert.rejects(backend.query(files, q, AbortSignal.abort()), { name: 'AbortError' })
    await assert.rejects(backend.query(new AbortedSnapshot(files), q, controller.signal), { name: 'AbortError' })
    assert.deepEqual(await query(backend, files, 'diagnostics', 'main.ts'), [])
  } finally {
    await backend.dispose()
    await backend.dispose()
  }
  assert.equal((await backend.query(files, q, new AbortController().signal)).status, 'unavailable')
})
