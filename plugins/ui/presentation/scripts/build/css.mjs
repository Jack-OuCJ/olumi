/**
 * css.mjs — check and join stylesheets on the syntax tree (D9). Enforce scope,
 * host-token and @composer-gate contracts, generated tokens and layer limits.
 */
import fs from 'node:fs'
import path from 'node:path'
import postcss from 'postcss'
import selectorParser from 'postcss-selector-parser'
import { featureSheet } from './feature-sheets.mjs'
import { sheetTemplate } from './part-template.mjs'
import { bucketSelectors } from './selector-buckets.mjs'
import { minifyCss } from '../shared/minify-css.mjs'
import { ACCOUNT_MENU_ATTR, HERO_MENU_ATTR, MORE_MENU_ATTR, PART_ATTR, SKIN_PART_MARKS } from '../../packages/client/src/constants.ts'
import { holdRelations, partNames } from '../../packages/engine/src/parts-table.ts'
import { TOKEN_SHEET, tokenSheet } from './theme-tokens.mjs'

/** The selector root every skin rule hangs off. */
const SCOPE_TAG = 'body'
/** The element a rule painting the document has to be written on. */
const DOCUMENT_TAG = 'html'
const SCOPE_ATTRIBUTE = 'data-dsh-claude-style'
const SCOPE = `${SCOPE_TAG}[${SCOPE_ATTRIBUTE}]`
/** Surface sheets remain after the theme scope is removed (D74). */
const SURFACE_SCOPE_ATTRIBUTE = 'data-dsh-claude-surface'
/** The comment in a gated sheet below which every rule follows the composer preference. */
const COMPOSER_GATE_MARKER = '@composer-gate'
/** Only sibling-local stacking may use a literal z-index; host surfaces need tokens (D9). */
const LOCAL_LAYER = /^(?:auto|-1|[0-9])$/

/** Match declaration values, not identifiers; mechanical linear and step timing stay literal (D9). */
const TIME_PATTERN = /(?<![\w.#-])(\d*\.?\d+)(ms|s)(?![\w-])/g
const EASE_PATTERN = /(?<![\w-])(?:ease|ease-in|ease-out|ease-in-out)(?![\w-])|cubic-bezier\(/

/** The attribute carrying the skin's own names for host elements; the one host anchor a rule reads (D3). */
const PART_ATTRIBUTE = 'data-dsh-claude-part'
/** The attribute carrying what an element's subtree holds; a relation the pass answers (D9). */
const HOLDS_ATTRIBUTE = 'data-dsh-claude-holds'

/** The compound a selector node sits in: its siblings up to the nearest combinators. */
function compoundOf(node) {
  const nodes = node.parent.nodes
  let start = nodes.indexOf(node)
  let end = start
  while (start > 0 && nodes[start - 1].type !== 'combinator') start--
  while (end < nodes.length - 1 && nodes[end + 1].type !== 'combinator') end++
  return nodes.slice(start, end + 1)
}

/** Whether a selector node sits inside a :not(). */
function negated(node) {
  for (let parent = node.parent; parent !== undefined; parent = parent.parent) {
    if (parent.type === 'pseudo' && parent.value.toLowerCase() === ':not') return true
  }
  return false
}

/** Find the scope compounds for one root tag outside :not(); a document rule enters through the mirror the browser half keeps on <html>. */
function scopeCompounds(selector, scopeAttribute = SCOPE_ATTRIBUTE, scopeTag = SCOPE_TAG) {
  const found = []
  selector.walkAttributes((attribute) => {
    if (attribute.attribute !== scopeAttribute || negated(attribute)) return
    const compound = compoundOf(attribute)
    if (compound.some((node) => node.type === 'tag' && node.value === scopeTag)) found.push({ attribute, compound })
  })
  return found
}

/**
 * Find a document root compound carrying the scope attribute. A rule that paints
 * <html> cannot hang off body, and the marks it reads are mirrored onto the root
 * (packages/client/src/core/root-mirror.ts); the root's own compound is the scope
 * of that rule.
 */
function documentScopes(selector, scopeAttribute = SCOPE_ATTRIBUTE) {
  return scopeCompounds(selector, scopeAttribute, DOCUMENT_TAG)
}

/** Whether a selector's scope compound carries `[attribute="value"]`. */
function carries(selector, attribute, value) {
  return scopeCompounds(selector).some(({ compound }) => compound.some((node) => node.type === 'attribute' && node.attribute === attribute && node.value === value))
}

/** A trailing combinator after :has() causes descendant-wide rematching; reject at every nesting level (D9). */
function checkHasPlacement(where, selector) {
  selector.walkPseudos((pseudo) => {
    if (pseudo.value.toLowerCase() !== ':has') return
    for (let node = pseudo; ;) {
      const level = node.parent
      if (level.nodes.slice(level.index(node) + 1).some((item) => item.type === 'combinator')) {
        throw new Error(`build: ${where} has a :has() followed by a combinator; mark the element from the skin's pass instead`)
      }
      if (level.parent.type !== 'pseudo') return
      node = level.parent
    }
  })
}

/** Read known attribute relations through data-dsh-claude-holds instead of querying them with :has() (D9). */
function checkHasMarks(where, selector) {
  selector.walkPseudos((pseudo) => {
    if (pseudo.value.toLowerCase() !== ':has') return
    if (compoundOf(pseudo).some((node) => node.type === 'tag' && node.value === DOCUMENT_TAG)) return
    pseudo.walkAttributes((attribute) => {
      throw new Error(`build: ${where} has a :has() asking whether an element holds [${attribute.attribute}]; write the relation in packages/engine/src/parts-table.ts and read ${HOLDS_ATTRIBUTE} instead`)
    })
  })
}

/** Gate host-token writes so follow-host mode can drop every override (D97). */
function checkTokenGates(label, rule, selectors, gates, names) {
  const every = (gate, value) => selectors.every((selector) => carries(selector, gate.attribute, value))
  for (const node of rule.nodes) {
    if (node.type !== 'decl' || !node.prop.startsWith('--')) continue
    const name = node.prop
    const where = `${label}:${node.source.start.line}`
    if (name.startsWith('--dsw-font-')) {
      if (!every(gates.typeface, gates.typeface.claude) && !every(gates.typeface, gates.typeface.system)) throw new Error(`build: ${where} writes ${name} outside the skin-owned typeface gates`)
    } else if (name.startsWith('--dsw-')) {
      if (!every(gates.palette, gates.palette.claude)) throw new Error(`build: ${where} writes ${name} outside the Claude palette gate`)
    }
    if (!name.startsWith('--dsh-claude-')) continue
    const gate = name.startsWith('--dsh-claude-font-') ? gates.typeface : gates.palette
    if (every(gate, gate.claude)) names.claude.add(name)
    if (every(gate, gate.host)) names.host.add(name)
  }
}

/** Whether a declaration is one of the motion properties the literal check reads. */
function motionProperty(prop) {
  return prop.startsWith('transition') || prop.startsWith('animation') || prop.startsWith('--')
}

/**
 * Hold every time and easing curve in a stylesheet to the token table (D9):
 * outside the token sheet itself, motion values are read as `var(--dsh-claude-…)`
 * and never written as literals, so one look at the token table answers what the
 * skin's motion is made of. `linear` and the step functions are timing rather
 * than a style choice, and a zero delay or duration is no motion at all, so both
 * stay in the sheets.
 */
function checkMotionLiterals(sheet, label, rule) {
  if (sheet.file === TOKEN_SHEET) return
  for (const node of rule.nodes) {
    if (node.type !== 'decl' || !motionProperty(node.prop)) continue
    const time = [...node.value.matchAll(TIME_PATTERN)].map((match) => match[0]).filter((value) => Number.parseFloat(value) !== 0)
    const easing = node.value.match(EASE_PATTERN)
    if (time.length === 0 && easing === null) continue
    const found = [...time, ...easing === null ? [] : [easing]].join(', ')
    throw new Error(`build: ${label}:${node.source.start.line} writes ${found} in ${node.prop}; read the token table in packages/client/src/${TOKEN_SHEET} (D9)`)
  }
}

/**
 * Hold every z-index in a stylesheet to the layer tokens (D9): a sheet orders
 * siblings inside its own box with a literal from -1 to 9, and anything that has
 * to clear what the host draws reads `var(--dsh-claude-layer-…)`, so the
 * levels the skin stacks on are one table.
 */
function checkLayerLiterals(sheet, label, rule) {
  if (sheet.file === TOKEN_SHEET) return
  for (const node of rule.nodes) {
    if (node.type !== 'decl' || node.prop !== 'z-index') continue
    const value = node.value.trim()
    if (LOCAL_LAYER.test(value) || /^var\(--dsh-claude-layer-[a-z0-9-]+\)$/.test(value)) continue
    throw new Error(`build: ${label}:${node.source.start.line} writes z-index: ${value}; above the local orders -1 to 9, read a layer from packages/client/src/${TOKEN_SHEET} (D9)`)
  }
}

/**
 * Record one sheet's keyframes, refusing a second body that says the same thing
 * as an earlier one: the same effect twice is what the shared presets are for
 * (D9). A keyframe's own curve cannot read a token — Chromium drops a `var()`
 * there and runs the stretch linear — so the curve goes on the animation and
 * the keyframes take it from there.
 *
 * @param seen - signature → `name (file:line)`, across the sheets in cascade order.
 */
function collectKeyframes(label, root, seen) {
  root.walkAtRules(/keyframes$/i, (at) => {
    at.walkDecls('animation-timing-function', (node) => {
      if (node.value.includes('var(')) throw new Error(`build: ${label}:${node.source.start.line} reads a token in a keyframe's animation-timing-function, which runs linear; give the animation that curve (D9)`)
    })
    const body = at.nodes.map((rule) => `${rule.selector}{${rule.nodes.filter((node) => node.type === 'decl').map((node) => `${node.prop}:${node.value.replace(/\s+/g, ' ')}`).join(';')}}`).join(' ')
    const where = `${at.params} (${label}:${at.source.start.line})`
    const first = seen.get(body)
    if (first !== undefined) throw new Error(`build: ${where} repeats the keyframes of ${first}; use the shared preset (D9)`)
    seen.set(body, where)
  })
}

/** Where a sheet's rules are reported: its file, or the generator that wrote it (scripts/build/feature-sheets.mjs). */
function sheetLabel(sheet) {
  return sheet.generated === undefined ? `packages/client/src/${sheet.file}` : `scripts/build/feature-sheets.mjs (${sheet.generated})`
}

/**
 * Parse one stylesheet, check every rule, and stamp the composer
 * gate below the marker of a gated sheet (D9). The composer preference decides
 * per page which composer surface the skin repaints, so the gate is one
 * attribute on `<body>` stamped onto the scope compound of every rule below
 * the marker; a gated sheet without the marker, or with no rule below it,
 * fails the build.
 *
 * @param keyframes - signature → where, across the sheets, for the repeat check (D9).
 * @param relations - relation name → where, for the hold-mark check (D9).
 * @returns the sheet's text, comments and formatting kept.
 */
function processSheet(sheet, text, gates, names, parts, relations, keyframes) {
  const label = sheetLabel(sheet)
  const root = postcss.parse(text, { from: label })
  const surface = sheet.scope === 'surface'
  const scopeAttribute = surface ? SURFACE_SCOPE_ATTRIBUTE : SCOPE_ATTRIBUTE
  // The composer gate is an attribute of the theme's own scope, which a surface sheet outlives.
  if (surface && sheet.gate === true) throw new Error(`build: ${label} is a surface sheet and cannot be composer-gated`)
  let markerEnd = null
  if (sheet.gate === true) {
    const marker = root.nodes.find((node) => node.type === 'comment' && node.text === COMPOSER_GATE_MARKER)
    if (marker === undefined) throw new Error(`build: ${label} is missing the /* ${COMPOSER_GATE_MARKER} */ marker`)
    markerEnd = marker.source.end.offset
  }
  let stamped = 0
  root.walkRules((rule) => {
    if (rule.parent.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return
    const where = `${label}:${rule.source.start.line}`
    const selectors = selectorParser().astSync(rule.selector)
    selectors.walkAttributes((attribute) => {
      if (attribute.attribute === HOLDS_ATTRIBUTE && attribute.operator === '~=' && typeof attribute.value === 'string' && !relations.has(attribute.value)) {
        relations.set(attribute.value, where)
      }
      if (attribute.attribute !== PART_ATTRIBUTE || attribute.operator !== '~=') return
      if (typeof attribute.value === 'string' && !parts.has(attribute.value)) parts.set(attribute.value, where)
    })
    const stamp = markerEnd !== null && rule.source.start.offset > markerEnd
    for (const selector of selectors.nodes) {
      const scopes = scopeCompounds(selector, scopeAttribute)
      const roots = documentScopes(selector, scopeAttribute)
      // A gated rule is stamped on its body compound, so a rule that only reaches
      // the document root would silently escape the composer gate.
      if (stamp && scopes.length === 0) throw new Error(`build: ${where} paints the document root in a gated sheet; a gated rule needs ${SCOPE_TAG}[${scopeAttribute}]`)
      if (scopes.length === 0 && roots.length === 0) throw new Error(`build: ${where} selector "${selector.toString().trim()}" is not under ${SCOPE_TAG}[${scopeAttribute}] or ${DOCUMENT_TAG}[${scopeAttribute}]`)
      checkHasPlacement(where, selector)
      checkHasMarks(where, selector)
      if (!stamp) continue
      for (const { attribute } of scopes) attribute.parent.insertAfter(attribute, selectorParser.attribute({ attribute: gates.composer }))
    }
    checkTokenGates(label, rule, selectors.nodes, gates, names)
    checkMotionLiterals(sheet, label, rule)
    checkLayerLiterals(sheet, label, rule)
    if (!stamp) return
    rule.selector = selectors.toString()
    stamped += 1
  })
  collectKeyframes(label, root, keyframes)
  if (markerEnd !== null && stamped === 0) throw new Error(`build: ${label} has no rules below /* ${COMPOSER_GATE_MARKER} */`)
  return root.toString()
}

/** Reject unknown part names that would leave selectors matching nothing (D3). */
function checkParts(parts, known) {
  if (known.size === 0) {
    throw new Error('build: packages/engine/src/parts-table.ts defines no part names')
  }
  for (const [name, where] of parts) {
    if (!known.has(name)) throw new Error(`build: ${where} reads the part "${name}", which packages/engine/src/parts-table.ts does not define`)
  }
}

/** Build relation tables with the same skin vocabulary the browser uses (D73). */
const vocabulary = { part: PART_ATTR, regions: { account: ACCOUNT_MENU_ATTR, hero: HERO_MENU_ATTR, more: MORE_MENU_ATTR }, marks: SKIN_PART_MARKS }

/** Reject unknown relations and unused declarations in both directions (D9). */
function checkHolds(relations, known) {
  const relationsTable = holdRelations(vocabulary)
  if (!Array.isArray(relationsTable)) throw new Error('build: packages/engine/src/parts-table.ts exports no hold relations')
  const declared = new Set()
  for (const relation of relationsTable) {
    declared.add(relation.name)
    for (const side of [relation.holder, relation.held, relation.scope]) {
      if (typeof side !== 'string') continue
      for (const match of side.matchAll(/\[data-dsh-claude-part~="([^"]+)"\]/g)) {
        if (!known.has(match[1])) {
          throw new Error(`build: the hold relation "${relation.name}" names the part "${match[1]}", which packages/engine/src/parts-table.ts does not define`)
        }
      }
    }
  }
  for (const [name, where] of relations) {
    if (!declared.has(name)) throw new Error(`build: ${where} reads the hold "${name}", which packages/engine/src/parts-table.ts does not declare`)
  }
  for (const name of declared) {
    if (!relations.has(name)) throw new Error(`build: the hold relation "${name}" is declared but no stylesheet reads it — take it out of HOLD_RELATIONS`)
  }
}

/** Run all source checks before minifying and joining the main and surface sheets (D74). */
export function buildStylesheet({ sheets, srcDir, tokenDoc, gates, images, featureConstants }) {
  const names = { claude: new Set(), host: new Set() }
  const parts = new Map()
  const relations = new Map()
  const keyframes = new Map()
  // A feature sheet travels alone (D108): it has no file to read, no rank to share
  // and no gate, and a feature mounts it by the name its generator has.
  const featureNames = new Set()
  for (const sheet of sheets) {
    if (sheet.scope !== 'feature') continue
    if (sheet.generated === undefined) throw new Error(`build: ${sheet.file} asks to travel with a feature; only a generated sheet can (D108)`)
    if (featureNames.has(sheet.generated)) throw new Error(`build: the generator "${sheet.generated}" travels with a feature twice; a feature mounts one sheet per name (D108)`)
    featureNames.add(sheet.generated)
  }
  const processed = sheets.map((sheet) => {
    const source = sheet.file === TOKEN_SHEET
      ? tokenSheet(tokenDoc, gates, images)
      : sheet.generated !== undefined
        ? featureSheet(sheet.generated, featureConstants)
        : fs.readFileSync(path.join(srcDir, sheet.file), 'utf8').replace(/\r\n/g, '\n')
    return { sheet, text: processSheet(sheet, source, gates, names, parts, relations, keyframes).replace(/\n+$/, '') }
  })
  const joined = (scope) => processed.filter((item) => item.sheet.scope === scope).map((item) => item.text).join('\n\n')
  for (const name of names.claude) {
    if (!names.host.has(name)) throw new Error(`build: ${name} is defined under the Claude palette or typeface but has no alias under the host's`)
  }
  const known = new Set(partNames(vocabulary))
  checkParts(parts, known)
  checkHolds(relations, known)
  const compile = text => sheetTemplate(bucketSheet(minifyCss(text)), PART_ATTRIBUTE)
  // A feature sheet travels with the feature that mounts it (D108): its rules are
  // not on the page while the feature is off, so they are minified and keyed apart
  // from the main sheet rather than joined into it.
  const feature = Object.fromEntries(processed
    .filter((item) => item.sheet.scope === 'feature')
    .map((item) => [item.sheet.generated, compile(item.text)]))
  return {
    main: compile(joined(undefined)),
    surface: compile(joined('surface')),
    feature,
  }
}

/**
 * Write every selector of a joined sheet out by its bucket keys (D101). The
 * checks above and the importance record read the selectors as the sources
 * write them, so this runs after them; the part template is cut from its result.
 */
function bucketSheet(text) {
  const root = postcss.parse(text)
  root.walkRules((rule) => {
    if (rule.parent.type === 'atrule' && /keyframes$/i.test(rule.parent.name)) return
    const written = bucketSelectors(rule.selector).map((item) => item.selector).join(',')
    if (written !== rule.selector) rule.selector = written
  })
  return root.toString()
}
