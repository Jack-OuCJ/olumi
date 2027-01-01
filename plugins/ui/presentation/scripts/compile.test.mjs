import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { basename, resolve } from 'node:path'
import { test } from 'node:test'
import { Script } from 'node:vm'
import { buildSync } from 'esbuild'
import { parse } from 'postcss'
import { presentationPlugin } from './compile.mjs'
import { loadTokens, resolvePalette } from './build/theme-tokens.mjs'
import { accentHover, accentInk, contrastRatio } from '../packages/client/src/shared/contrast.ts'

const root = resolve(import.meta.dirname, '../..')

const plugin = presentationPlugin(root)
const watch = new Set()
await plugin.buildStart.call({ addWatchFile: file => watch.add(file) })
function load(name) {
  const id = plugin.resolveId(`virtual:dsh-claude-style/${name}`)
  assert.ok(id, `Missing ${name} module`)
  return plugin.load(id)
}

test('primary labels retain 4.5:1 contrast over default and hover fills in both appearances', () => {
  const palettes = resolvePalette(loadTokens(resolve(root, 'presentation/packages/client/src')))
  assert.equal(palettes.size, 6)
  for (const [name, modes] of palettes) {
    for (const mode of ['light', 'dark']) {
      const values = modes.get(mode)
      assert.equal(values.get('--dsw-alias-label-primary-foreground'), 'var(--dsw-alias-brand-text)')
      for (const state of ['fill', 'hover']) {
        const fill = values.get(`--dsw-alias-button-primary-${state}`)
        assert.ok(contrastRatio(fill, values.get('--dsw-alias-brand-text')) >= 4.5, `${name} ${mode} ${state}`)
      }
    }
  }
  for (const accent of ['#101010', '#777777', '#888888', '#4d6bfe', '#f8f8f8']) {
    const ink = accentInk(accent)
    assert.ok(contrastRatio(accent, ink) >= 4.5 && contrastRatio(accentHover(accent, ink), ink) >= 4.5)
  }
})

test('typeface choices do not depend on proprietary fonts or a second plugin', () => {
  const { typeface } = JSON.parse(readFileSync(resolve(root, 'presentation/packages/client/src/theme/tokens.json'), 'utf8'))
  assert.doesNotMatch(JSON.stringify(typeface), /Anthropic|Claude Style/)
  const prose = typeface.find(item => item.token === '--dsh-claude-font-prose')
  assert.match(prose.claude, /serif/)
  assert.equal(prose.host, 'var(--dsw-font-family)')
})

test('the compiled theme gates composer restyling and mounts surface and reveal rules independently', async () => {
  const generated = await load('generated')
  const { STYLESHEET, SURFACE_STYLESHEET, FEATURE_STYLESHEETS, COMBINE_WORDS, PALETTE_CARDS } =
    await import(`data:text/javascript;base64,${Buffer.from(generated).toString('base64')}`)
  const main = STYLESHEET.text.join('')
  assert.ok(main.includes('body[data-dsh-claude-style][data-dsh-claude-composer-active] [data-composer-card]'))
  const mark = readFileSync(resolve(root, 'src/client/assets/olumi.svg'), 'base64')
  assert.ok(main.includes(`--dsh-claude-image-olumi-mark: url(data:image/svg+xml;base64,${mark})`))
  assert.ok(main.includes('.dsh-claude-home-heat-cell[data-level='))
  assert.ok(!main.includes('::highlight(dsh-claude-tok-'))
  assert.ok(FEATURE_STYLESHEETS['reveal-steps'].text.join('').includes('::highlight(dsh-claude-tok-0)'))
  assert.ok(SURFACE_STYLESHEET.text.join('').includes('body[data-dsh-claude-surface]'))
  assert.ok(STYLESHEET.rules.length > 0)
  assert.equal(STYLESHEET.text.length, STYLESHEET.rules.length + 1)
  assert.equal(STYLESHEET.ordinals.length, STYLESHEET.rules.length)
  assert.equal(COMBINE_WORDS.openai, 'GPT')
  assert.ok(!('claude' in COMBINE_WORDS))
  assert.ok(PALETTE_CARDS.some(card => card.id === 'forest'))
})

test('the history snapshot fills its panel in local units under page zoom', async () => {
  const generated = await load('generated')
  const { STYLESHEET } = await import(`data:text/javascript;base64,${Buffer.from(generated).toString('base64')}`)
  const sizes = {}
  parse(STYLESHEET.text.join('')).walkRules(rule => {
    if (!rule.selectors.some(selector => selector.endsWith('[data-dsh-claude-history-panel]::view-transition-group(claude-history)'))) return
    rule.walkDecls(/^(width|height)$/, decl => { sizes[decl.prop] = decl.value })
  })
  assert.deepEqual(sizes, { width: '100%', height: '100%' })
})

test('feature imports preserve deferred installation, eager copy and separately loaded settings controls', () => {
  const edges = contents => buildSync({
    stdin: { contents }, bundle: true, external: ['*'], write: false, format: 'esm', metafile: true,
  }).metafile.inputs['<stdin>'].imports
  const features = edges(load('features'))
  const lazy = features.filter(edge => edge.kind === 'dynamic-import').map(edge => basename(edge.path)).sort()
  assert.deepEqual(lazy, ['composer-markdown.ts', 'context-stats.ts', 'mascot.ts', 'search.ts', 'send-flight.ts', 'settings.ts', 'turn-nav.ts'])
  const eager = features.filter(edge => edge.kind === 'import-statement').map(edge => basename(edge.path))
  assert.ok(eager.includes('home-layout.ts') && eager.includes('mascot.copy.json'))
  assert.ok(!eager.some(file => file.endsWith('.settings.ts') || lazy.includes(file)))
  const controls = edges(load('settings-controls'))
  assert.ok(controls.some(edge => edge.path.endsWith('home.settings.ts')))
  assert.ok(controls.some(edge => edge.path.endsWith('chat-reveal.settings.ts')))
})

test('only an active diagram request loads Mermaid; the opaque iframe never embeds the message', async t => {
  let loads = 0
  const hooks = registerHooks({
    resolve(id, context, next) {
      if (id === 'virtual:dsh-claude-style/chunk-modules') return { url: id, shortCircuit: true }
      return next(id, context)
    },
    load(id, context, next) {
      if (id !== 'virtual:dsh-claude-style/chunk-modules') return next(id, context)
      loads++
      return { format: 'module', source: load('chunk-modules'), shortCircuit: true }
    },
  })
  t.after(() => hooks.deregister())
  const { createRenderer } = await import('../packages/client/src/features/chat-diagrams/renderer.ts')
  const renderer = createRenderer()
  t.after(() => renderer.dispose())
  const request = { source: 'graph TD; PrivateSessionLabel --> Output' }
  assert.equal(await renderer.render(request, AbortSignal.abort()), null)
  assert.equal(loads, 0)
  const attrs = new Map()
  const iframe = Object.assign(new EventTarget(), {
    style: {}, setAttribute: (key, value) => attrs.set(key, value),
    remove() { this.removed = true },
  })
  let appended
  globalThis.window = { setTimeout }
  globalThis.document = { createElement: tag => tag === 'iframe' ? iframe : null, body: { append: frame => { appended = frame } } }
  t.after(() => { delete globalThis.window; delete globalThis.document })
  const pending = renderer.render(request, new AbortController().signal)
  await Promise.race([pending, new Promise(resolve => setImmediate(resolve))])
  assert.equal(loads, 1)
  assert.equal(appended, iframe)
  assert.equal(attrs.get('sandbox'), 'allow-scripts')
  assert.ok(iframe.srcdoc.includes("default-src 'none'"))
  assert.ok(!iframe.srcdoc.includes('PrivateSessionLabel'))
  const nonce = iframe.srcdoc.match(/script-src 'nonce-([^']+)'/)[1]
  const script = iframe.srcdoc.split(`<script nonce="${nonce}">`)[1].split('</script>')[0]
  assert.ok(script.includes('mermaid.initialize'))
  new Script(script)
  renderer.dispose()
  assert.equal(await pending, null)
  assert.equal(iframe.removed, true)
})
