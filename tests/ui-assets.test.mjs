import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, cpSync, linkSync, mkdirSync, mkdtempDisposableSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import manifest from '../scripts/ui-assets.json' with { type: 'json' }

async function fixture(t) {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'olumi-ui-'))
  t.after(() => temp.remove())
  const base = realpathSync(temp.path)
  const root = join(base, 'product')
  const input = join(base, 'source')
  const stage = join(base, 'stage')
  mkdirSync(root)
  mkdirSync(input)
  const sha256 = {}
  for (const character of ['claudegirl', 'knitgirl']) {
    mkdirSync(join(input, character))
    const names = Object.keys(manifest.sha256).filter(name => name.startsWith(`${character}/`))
    assert.equal(names.length, 26)
    for (const name of names) {
      assert.match(manifest.sha256[name], /^[0-9a-f]{64}$/)
      writeFileSync(join(input, name), name)
      sha256[name] = createHash('sha256').update(name).digest('hex')
    }
  }
  copyFileSync(new URL('../scripts/ui-assets.mjs', import.meta.url), join(root, 'ui-assets.mjs'))
  writeFileSync(join(root, 'ui-assets.json'), JSON.stringify({ sha256 }))
  const api = await import(pathToFileURL(join(root, 'ui-assets.mjs')))
  return { ...api, root, input, stage }
}

test('only an explicit verified pack changes the public build input and stages two sets of 26 sheets', async t => {
  const { uiAssets, root, input, stage } = await fixture(t)
  assert.deepEqual(uiAssets(root), { id: 'none', files: {} })
  writeFileSync(join(input, 'other.png'), 'not part of either character')
  const pack = uiAssets(root, input, stage)
  assert.match(pack.id, /^[0-9a-f]{64}$/)
  assert.equal(Object.keys(pack.files).length, 52)
  assert.deepEqual(pack, uiAssets(root, input))
  assert.ok(!JSON.stringify(pack).includes(input))
  const name = Object.keys(pack.files).find(name => /^mascot\/knitgirl\/idle-[a-f0-9]{12}\.png$/.test(name))
  assert.equal(readFileSync(join(stage, name), 'utf8'), 'knitgirl/idle.png')
})

test('explicit invalid, modified or redirected inputs never fall back to a previous pack', async t => {
  const { uiAssets, root, input } = await fixture(t)
  for (const path of ['', 'relative', root, join(input, 'missing')]) assert.throws(() => uiAssets(root, path), /directory/)
  assert.throws(() => uiAssets(input, input), /directory/)
  const file = join(input, 'knitgirl/idle.png')
  writeFileSync(file, 'edited')
  assert.throws(() => uiAssets(root, input), /SHA-256/)
  writeFileSync(file, 'knitgirl/idle.png')
  const other = join(input, 'not-allowed.png')
  renameSync(file, other)
  assert.throws(() => uiAssets(root, input), /file set/)
  symlinkSync(other, file)
  assert.throws(() => uiAssets(root, input), /link/)
  renameSync(file, join(input, 'alias'))
  linkSync(other, file)
  assert.throws(() => uiAssets(root, input), /link/)
  writeFileSync(join(input, 'claudegirl/bonus.png'), 'extra')
  assert.throws(() => uiAssets(root, input), /file set/)
  renameSync(join(input, 'claudegirl'), join(input, 'another'))
  symlinkSync('another', join(input, 'claudegirl'), 'dir')
  assert.throws(() => uiAssets(root, input), /directory/)
})

// Stand in only for the engine's build preset. Exercise the product config and its browser code together.
test('the browser face emits the verified pack before recording and exposes only known actions', async t => {
  const { uiAssets, root, input, stage } = await fixture(t)
  const pack = uiAssets(root, input, stage)
  const plugin = join(root, 'olumi-ui')
  mkdirSync(plugin)
  writeFileSync(join(root, 'tsdown.client.ts'), `export const clientBundle = () => () => [
    { name: 'host' }, { name: '@deepseek-ai/dsh-client-olumi-ui/client', platform: 'browser', define: {MODE:'test'} },
  ]`)
  mkdirSync(join(root, 'modules/src'), { recursive: true })
  writeFileSync(join(root, 'modules/src/assets.ts'), 'export const packageAssetReference = (pkg, file) => `plugins/${pkg}/assets/${file}`')
  mkdirSync(join(plugin, 'presentation/scripts'), { recursive: true })
  writeFileSync(join(plugin, 'presentation/scripts/compile.mjs'), 'export const presentationPlugin = () => ({ name: "presentation" })')
  copyFileSync(new URL('../plugins/ui/tsdown.config.ts', import.meta.url), join(plugin, 'tsdown.config.ts'))
  const { default: configure } = await import(pathToFileURL(join(plugin, 'tsdown.config.ts')))
  const original = process.env.OLUMI_UI_ASSET_STAGE
  t.after(() => {
    if (original === undefined) delete process.env.OLUMI_UI_ASSET_STAGE
    else process.env.OLUMI_UI_ASSET_STAGE = original
  })
  process.env.OLUMI_UI_ASSET_STAGE = JSON.stringify({ stage, files: pack.files })
  const [host, client] = configure({})
  assert.deepEqual(host, { name: 'host' })
  assert.equal(client.define.MODE, 'test')
  const urls = client.define.__OLUMI_MASCOT_URLS__
  assert.ok(urls, 'expected a browser URL table')
  assert.ok(!urls.includes(stage))
  const emitted = new Map()
  const emit = () => client.plugins.at(-1).buildStart.call({ emitFile: file => emitted.set(file.fileName, file.source) })
  emit()
  assert.equal(emitted.size, 52)
  const code = readFileSync(new URL('../plugins/ui/src/client/mascot/assets.ts', import.meta.url), 'utf8')
  writeFileSync(join(plugin, 'client.ts'), `const __OLUMI_MASCOT_URLS__ = ${urls}\n${code}`)
  const { mascotUrl } = await import(pathToFileURL(join(plugin, 'client.ts')))
  const url = mascotUrl('knitgirl', 'idle')
  assert.match(url, /^plugins\/@deepseek-ai\/dsh-client-olumi-ui\/assets\/mascot\/knitgirl\/idle-[0-9a-f]{12}\.png$/)
  assert.equal(emitted.get(url.split('olumi-ui/')[1]).toString(), 'knitgirl/idle.png')
  for (const action of ['../idle', 'idle.png', 'toString', 'unknown']) assert.equal(mascotUrl('knitgirl', action), undefined)
  writeFileSync(join(stage, url.split('/assets/')[1]), 'changed')
  assert.throws(emit, /mascot/i)
  delete process.env.OLUMI_UI_ASSET_STAGE
  assert.equal(configure({})[1].define.__OLUMI_MASCOT_URLS__, '{}')
  const plain = await import('../plugins/ui/src/client/mascot/assets.ts')
  assert.equal(plain.mascotUrl('knitgirl', 'idle'), undefined)
})

test('neither unlicensed leftovers nor an incomplete official bundle can earn a receipt', async t => {
  const { uiAssets, verifyUiAssets, root, input, stage } = await fixture(t)
  const lib = join(root, 'packages/client/olumi-ui/lib')
  const target = join(lib, 'assets')
  const brand = join(lib, '../src/client/assets')
  mkdirSync(target, { recursive: true })
  mkdirSync(brand, { recursive: true })
  const svg = '<svg></svg>'
  const mark = `olumi-${createHash('sha1').update(svg).digest('hex').slice(0, 12)}.svg`
  writeFileSync(join(brand, 'olumi.svg'), svg)
  writeFileSync(join(target, mark), svg)
  const empty = uiAssets(root)
  const official = uiAssets(root, input, stage)
  verifyUiAssets(root, empty)
  assert.throws(() => verifyUiAssets(root, official), /mascot/i)
  writeFileSync(join(target, mark), '<svg>wrong mark</svg>')
  assert.throws(() => verifyUiAssets(root, empty), /output/)
  writeFileSync(join(target, mark), svg)
  renameSync(join(stage, 'mascot'), join(target, 'mascot'))
  verifyUiAssets(root, official)
  assert.throws(() => verifyUiAssets(root, empty), /mascot/i)
  writeFileSync(join(target, 'bonus.png'), 'not part of the pack')
  assert.throws(() => verifyUiAssets(root, official), /mascot/i)
  renameSync(join(target, 'bonus.png'), join(root, 'bonus'))
  writeFileSync(join(target, Object.keys(official.files)[0]), 'wrong bytes')
  assert.throws(() => verifyUiAssets(root, official), /mascot/i)
})

test('the product CLI checks the explicit input before preparation or incremental reuse', t => {
  const temp = mkdtempDisposableSync(join(tmpdir(), 'olumi-ui-cli-'))
  t.after(() => temp.remove())
  const cwd = realpathSync(temp.path)
  for (const name of ['scripts', 'package.json', 'product/product.json', 'engine/engine.lock.json', 'engine/overlay.json']) {
    cpSync(new URL(`../${name}`, import.meta.url), join(cwd, name), { recursive: true })
  }
  const env = { PATH: process.env.PATH, HOME: cwd, OLUMI_DSH_SOURCE: join(cwd, 'missing'), OLUMI_UI_ASSETS_DIR: 'relative' }
  for (const args of [['web', '--incremental'], ['plugin', 'ui'], ['desktop'], ['mac', '--development']]) {
    if (args[0] === 'mac' && process.platform !== 'darwin') continue
    const result = spawnSync(process.execPath, ['scripts/cli.mjs', ...args], { cwd, env, encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /external mascot directory/)
  }
})
