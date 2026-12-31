import assert from 'node:assert/strict'
import { existsSync, mkdtempDisposableSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const ui = '@deepseek-ai/dsh-client-olumi-ui'
const version = '0.4.0-rc.1'
const provider = {
  name: ui, version, exports: { './client': './lib/client.js' },
  dsh: { client: { platform: 'web' } },
}

test('load against the product graph and keep both developer guides in sync', async () => {
  const { builtins, lock } = await import('../../scripts/engine.mjs')
  const { preflight } = await import('./dev.mjs')
  const read = name => readFileSync(new URL(`../../${name}`, import.meta.url), 'utf8')
  preflight(builtins.map(id => JSON.parse(read(`plugins/${id}/package.json`))), lock.version)
  assert.equal(read('.agents/skills/olumi-ui/SKILL.md'), read('.claude/skills/olumi-ui/SKILL.md'))
})

test('before launch: require the assembled public UI package at the example version', async () => {
  const { preflight } = await import('./dev.mjs')
  assert.throws(() => preflight([], version), /缺少.*olumi-ui/)
  assert.throws(() => preflight([{ ...provider, exports: {} }], version), /缺少.*client/)
  const client = { types: './lib/types/client/index.d.ts' }
  assert.throws(() => preflight([{ ...provider, exports: { './client': client } }], version), /缺少.*client/)
  preflight([{ ...provider, exports: { './client': { ...client, default: './lib/client.js' } } }], version)
  assert.throws(() => preflight([{ ...provider, version: '0.3.0' }], version), /版本不兼容/)
  assert.throws(() => preflight([provider], '0.3.0'), /版本不兼容/)
  preflight([provider], version)
})

test('external graph rejects missing suppliers and indirect cycles through /client', async () => {
  const { preflight } = await import('./dev.mjs')
  const depends = (name, id) => ({ ...provider, name, dsh: { client: { platform: 'web', external: [id] } } })
  const page = depends(ui, 'helper/client')
  assert.throws(() => preflight([page], version), /缺少.*helper/)
  assert.throws(() => preflight([page, depends('helper', '@olumi/ui-playground/client')], version), /循环依赖/)
  preflight([page, { ...provider, name: 'helper' }], version)
})

test('isolate one selected client and retain the original directory picker patch', async () => {
  const { preparePatch } = await import('./dev.mjs')
  const picker = readFileSync(new URL('../../.olumi/engine/apps/web/tests/pin-browse-picker.overlay.yml', import.meta.url), 'utf8')
  for (const button of [false, true]) {
    using temp = mkdtempDisposableSync(join(import.meta.dirname, 'fixture with spaces-'))
    const path = preparePatch(temp.path, button)
    assert.equal(realpathSync(path), path)
    const patch = readFileSync(path, 'utf8')
    assert.ok(patch.startsWith(picker))
    const host = join(temp.path, 'index.js')
    assert.ok(patch.includes(pathToFileURL(host).href))
    assert.equal(typeof (await import(pathToFileURL(host))).apply, 'function')
    const pkg = JSON.parse(readFileSync(join(temp.path, 'package.json')))
    const selected = button ? 'button.js' : 'client.js'
    assert.equal(readFileSync(join(temp.path, pkg.exports['./client']), 'utf8'), readFileSync(join(import.meta.dirname, selected), 'utf8'))
    assert.equal(existsSync(join(temp.path, 'dev.mjs')), false)
  }
})
