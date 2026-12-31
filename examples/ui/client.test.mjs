import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import example from './package.json' with { type: 'json' }

const require = createRequire(new URL('../../.olumi/engine/packages/client/ui-react/package.json', import.meta.url))
const { JSDOM } = require('jsdom')
const { window } = new JSDOM()
Object.assign(globalThis, { window, document: window.document })
const React = require('react')
const { cleanup, fireEvent, render } = require('@testing-library/react')
test.afterEach(cleanup)

// Stand in for the two native controls at the public module boundary, not a product preview.
async function section(entry, controls) {
  let row, Page, text
  window.__ModuleLoader__ = { load(module) { row = module } }
  await import(entry)
  assert.equal(row?.id, example.name)
  const plugin = row.factory(id => {
    if (id === 'react') return React
    assert.equal(id, '@deepseek-ai/dsh-client-olumi-ui/client')
    return controls
  })
  plugin.apply({
    effect: fn => fn(),
    locale: { register(ns, dict) { text = dict.zh } },
    slots: {
      inject: (name, fn) => fn(),
      register(options, component) {
        if (options.name === 'olumi.composer.directory') {
          assert.equal(typeof component, 'function')
          return
        }
        assert.equal(options.name, 'settings.section')
        assert.equal(Page, undefined)
        Page = component
      },
    },
  })
  assert.ok(Page, 'missing settings section')
  const t = (key, args) => text[key].replace(/\{(\w+)\}/g, (_, name) => args[name])
  return () => render(React.createElement(Page, { t }))
}

test('A2: keep a draft across section changes and submit it once', async () => {
  let preview
  const open = await section('./client.js', {
    SettingsLayout: 'section', Input: 'input', Button: 'button',
    registerSettingsSection(_, options) { preview = options },
  })
  const first = open()
  fireEvent.change(first.getByRole('textbox', { name: '示例文本' }), { target: { value: 'Hello' } })
  first.unmount()
  const next = open()
  assert.equal(next.getByRole('textbox').value, 'Hello')
  fireEvent.click(next.getByRole('button', { name: '提交' }))
  assert.equal(next.getByRole('status').textContent, '已提交 1 次：Hello')
  fireEvent.click(next.getByRole('button', { name: '重置' }))
  assert.equal(next.getByRole('textbox').value, '')
  assert.equal(next.getByRole('status').textContent, '')
  assert.equal(preview?.id, 'olumi-settings-example')
  assert.ok(preview.fonts.includes('Maple Mono'))
  assert.ok(!preview.fonts.includes('Missing Mono'))
  const { store } = preview
  const initial = store.getSnapshot()
  fireEvent.click(next.getByRole('button', { name: '下次保存失败' }))
  await assert.rejects(store.save({ codeFont: 'Missing Mono' }))
  assert.equal(store.getSnapshot(), initial)
  await store.save({ codeFont: 'Missing Mono' })
  assert.equal(store.getSnapshot().codeFont, 'Missing Mono')
  fireEvent.click(next.getByRole('button', { name: '重置' }))
  assert.equal(store.getSnapshot().codeFont, 'Maple Mono')
  next.unmount()
})

test('A7: standalone button only consumes Button and handles a click', async () => {
  const requested = []
  const open = await section('./button.js', new Proxy({ Button: 'button' }, {
    get(target, key) { requested.push(key); return target[key] },
  }))
  const page = open()
  fireEvent.click(page.getByRole('button'))
  assert.equal(page.getByRole('button').textContent, '点击次数：1')
  assert.deepEqual(requested, ['Button'])
  page.unmount()
})
