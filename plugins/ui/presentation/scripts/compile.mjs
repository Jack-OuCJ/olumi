/** Compile the presentation sources into the existing olumi-ui client graph. */
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import * as constants from '../packages/client/src/constants.ts'
import { combineLockups } from './build/combines.mjs'
import { buildStylesheet } from './build/css.mjs'
import { FEATURE_SHEET_CONSTANTS } from './build/feature-sheets.mjs'
import { loadTokens, TOKEN_SHEET } from './build/theme-tokens.mjs'
import { motionValues } from './shared/motion-tokens.mjs'
import { readManifests } from './shared/read-manifests.mjs'

// Shared, theme and feature styles form one cascade. The numbers are part of
// the manifest contract: e.g. wallpaper must follow the surfaces it overrides.
const THEME_SHEETS = [
  { file: TOKEN_SHEET, rank: 5 },
  { file: 'theme/tokens.css', rank: 10 },
  { file: 'theme/typography.css', rank: 20 },
  { file: 'theme/chat-document.css', rank: 21 },
  { file: 'shared/motion.css', rank: 25 },
  { file: 'shared/popover.css', rank: 30 },
  { file: 'shared/swapping-text.css', rank: 35 },
  { file: 'shared/segment-control.css', rank: 38 },
  { file: 'shared/sliding-pill.css', rank: 40 },
  { file: 'shared/masked.css', rank: 45 },
  { file: 'shared/pointer-hint.css', rank: 47 },
  { file: 'shared/modal-host.css', rank: 48 },
  { file: 'theme/chrome.css', rank: 50 },
  { file: 'theme/table-scroll-shadow.css', rank: 56 },
  { file: 'theme/hero.css', rank: 70 },
  { file: 'theme/sidebar.css', rank: 110 },
  { file: 'theme/third-party.css', rank: 300 },
  { file: 'shared/page-scale.css', rank: 390 },
  { file: 'theme/wallpaper.css', rank: 400 },
]

function styleFiles(manifests) {
  const sheets = [...THEME_SHEETS]
  for (const { dir, stylesheets } of manifests) {
    for (const sheet of stylesheets) {
      sheets.push(sheet.generated ? sheet : { ...sheet, file: `features/${dir}/${sheet.file}` })
    }
  }
  sheets.sort((a, b) => a.rank - b.rank)
  for (let i = 1; i < sheets.length; i++) {
    const prev = sheets[i - 1]
    const next = sheets[i]
    if (prev.rank === next.rank) throw Error(`${prev.file ?? prev.generated} and ${next.file ?? next.generated} share the stylesheet rank ${next.rank}`)
  }
  return sheets
}

function generated(root, srcDir, manifests, watch) {
  const sheets = styleFiles(manifests)
  for (const sheet of sheets) if (sheet.file) watch(join(srcDir, sheet.file))
  watch(join(srcDir, 'theme/tokens.schema.json'))
  const tokenDoc = loadTokens(srcDir)
  const c = constants
  const gates = {
    composer: c.COMPOSER_ATTR,
    palette: { attribute: c.PALETTE_ATTR, claude: c.PALETTE_CLAUDE, host: c.PALETTE_HOST },
    paletteCard: { attribute: c.PALETTE_CARD_ATTR },
    customEdges: { attribute: c.CUSTOM_EDGES_ATTR, values: c.PALETTE_EDGES },
    typeface: { attribute: c.TYPEFACE_ATTR, claude: c.TYPEFACE_CLAUDE, system: c.TYPEFACE_SYSTEM, host: c.TYPEFACE_HOST },
    brand: { attribute: c.BRAND_ATTR, defaults: c.BRAND_DEFAULT_PRESETS },
  }
  for (const name of FEATURE_SHEET_CONSTANTS) {
    if (c[name] === undefined) throw Error(`Missing feature stylesheet constant: ${name}`)
  }
  const mark = readFileSync(watch(join(root, 'src/client/assets/olumi.svg')), 'base64')
  const images = { 'olumi-mark': `data:image/svg+xml;base64,${mark}` }
  const css = buildStylesheet({ sheets, srcDir, tokenDoc, gates, images, featureConstants: c })
  const icons = join(root, 'presentation/packages/assets/src/icons/combine')
  const lockups = [...combineLockups(readdirSync(icons).sort().filter(file => file.endsWith('.svg')).map(file =>
    [`icons/combine/${file}`, readFileSync(watch(join(icons, file)), 'utf8')]))]
  const values = {
    STYLESHEET: css.main,
    SURFACE_STYLESHEET: css.surface,
    FEATURE_STYLESHEETS: css.feature,
    COMBINE_SVGS: Object.fromEntries(lockups.map(([id, item]) => [id, item.svg])),
    COMBINE_WORDS: Object.fromEntries(lockups.map(([id, item]) => [id, item.word])),
    CLIENT_VERSION: JSON.parse(readFileSync(watch(join(root, 'package.json')), 'utf8')).version,
    MOTION: motionValues(tokenDoc),
    PALETTE_CARDS: tokenDoc.palette.cards,
  }
  const source = Object.entries(values).map(([key, value]) => `export const ${key} = ${JSON.stringify(value)}`).join('\n')
  const revision = createHash('sha256').update(source).update(JSON.stringify(manifests)).digest('hex').slice(0, 12)
  return `${source}\nexport const BUILD_ID = "${revision}"`
}

const RUNTIME_FIELDS = ['id', 'handle', 'order', 'pref', 'prefValues', 'ungated', 'yieldsTo', 'settingsRows']

function registry(src, manifests) {
  const imports = []
  const entries = []
  const loaders = []
  const controls = []
  const rows = []
  for (const manifest of manifests) {
    const { id, dir, settingsRows } = manifest
    const specifier = JSON.stringify(join(src, manifest.main))
    const fields = RUNTIME_FIELDS.filter(key => manifest[key] !== undefined)
      .map(key => `${key}: ${JSON.stringify(manifest[key])}`)
    if (manifest.load === 'deferred') {
      // Keep imports literal so Rolldown shares modules and DSH owns the chunk URLs.
      loaders.push(`${id}: () => import(${specifier})`)
      fields.push(`chunk: ${JSON.stringify(id)}`)
    } else {
      imports.push(`import { install as install_${id} } from ${specifier}`)
      fields.push(`install: install_${id}`)
    }
    if (settingsRows) {
      const base = join(src, 'features', dir, dir)
      imports.push(`import copy_${id} from ${JSON.stringify(`${base}.copy.json`)}`)
      fields.push(`copy: copy_${id}`)
      if (settingsRows.some(row => row.control || row.asideControl || row.status)) {
        controls.push(`import { controls as rows_${id} } from ${JSON.stringify(`${base}.settings.ts`)}`)
        rows.push(`${id}: rows_${id}`)
      }
    }
    entries.push(`{ ${fields.join(', ')} }`)
  }
  return {
    features: `${imports.join('\n')}\nexport const FEATURES = [${entries.join(',\n')}]\nexport const FEATURE_LOADERS = {${loaders.join(',\n')}}`,
    controls: `${controls.join('\n')}\nexport const ROW_CONTROLS = {${rows.join(',\n')}}`,
  }
}

// Only the iframe evaluates this self-contained script. Loading its client chunk
// exports a string, not Mermaid or a second module loader on the host window.
function diagramScript(root, src, watch) {
  const library = createRequire(join(root, 'package.json')).resolve('mermaid/dist/mermaid.min.js')
  const result = buildSync({
    absWorkingDir: src, entryPoints: ['features/chat-diagrams/frame.ts'],
    bundle: true, format: 'iife', minify: true, write: false, metafile: true,
    banner: { js: `${readFileSync(watch(library), 'utf8')}\n;` },
  })
  for (const file of Object.keys(result.metafile.inputs)) watch(join(src, file))
  return `export const MERMAID_FRAME = ${JSON.stringify(result.outputFiles[0].text)}`
}

// tsdown may bundle its config in a temporary location. Only the caller knows
// the assembled package root, so never locate build inputs via import.meta.
export function presentationPlugin(root) {
  const src = join(root, 'presentation/packages/client/src')
  const modules = new Map()
  return {
    name: 'olumi-presentation',
    buildStart() {
      const watch = path => {
        this.addWatchFile(path)
        return path
      }
      const manifests = readManifests(src)
      for (const { file } of manifests) watch(join(src, file))
      const { features, controls } = registry(src, manifests)
      modules.set('features', features)
      modules.set('settings-controls', controls)
      modules.set('generated', generated(root, src, manifests, watch))
      modules.set('chunk-modules', diagramScript(root, src, watch))
    },
    resolveId(id) {
      const prefix = 'virtual:dsh-claude-style/'
      if (id.startsWith(prefix) && modules.has(id.slice(prefix.length))) return `\0${id}`
    },
    load(id) {
      const prefix = '\0virtual:dsh-claude-style/'
      if (id.startsWith(prefix)) return modules.get(id.slice(prefix.length))
    },
  }
}
