import { writeBodyProperty } from '../../../engine/src/body-properties.ts'
import { BACKGROUND_OPACITY_ATTR, BACKGROUND_OPACITY_MAX, BACKGROUND_OPACITY_VAR, BRAND_ATTR, CHAT_STYLE_ATTR, COMPOSER_ATTR, COMPOSER_GAP_ATTR, COMPOSER_GAP_THEME, CONTEXT_DISPLAY_ATTR, CONTEXT_NUMBERS_ATTR, EFFORT_ACCENT_ATTR, FOOTER_ATTR, INTERFACE_FONT_SIZE_ATTR, INTERFACE_FONT_SIZE_VAR, MASCOT_ATTR, MOTION_ATTR, MOTION_FULL, MOTION_REDUCED, ONGOING_INDICATOR_ATTR, ONGOING_SIDE_ATTR, PAGE_ZOOM_ATTR, PAGE_ZOOM_VAR, PACKAGE_NAME, PALETTE_ATTR, PALETTE_CARD_ATTR, SEARCH_STYLE_ATTR, SIDEBAR_BRAND_ATTR, SIDEBAR_LAYOUT_ATTR, STATS_POSITION_ATTR, STATUS_MOTION_ATTR, TURN_NAV_POSITION_ATTR, TYPEFACE_ATTR } from '../constants'
import { backgroundOpacityOf, projectBackgroundOpacity } from '../shared/background-opacity'
import { FONT_AREAS, fontSizePx, interfaceFontSizeOf, projectInterfaceFontSize } from '../shared/interface-font-size'
import { pageZoomOf, pageZoomText, projectPageZoomFactor } from '../shared/page-zoom'
import { clearCustomTypefaces, projectCustomTypefaces } from '../shared/typeface'
import type { PrefKey, Prefs } from '../constants'
import type { HostContext } from '../../../engine/src/host.ts'
import { APPEARANCE_RECORD_KEYS } from '../../../contracts/src/appearance-overlays.ts'
import { clampPrefs, nativePatch, presentationPrefs, visualPrefs, PALETTE_PRESETS } from '../../../contracts/src/prefs.ts'
import { parsePaletteScheme } from '../../../contracts/src/palette-schemes.ts'
import { notifyAll } from '../../../engine/src/notify.ts'
import { createSettingsBinding } from '../../../engine/src/settings-binding.ts'
import { pageOwner } from '../shared/visual-owner'
import { paletteCardOf } from '../shared/palette-scheme'
import { clearDocumentMarks, installDocumentMarks, mirrorDocumentMarks } from './root-mirror'

/** Record fields whose UI edits always use the overlay, independent of their storage layer. */
const RECORD_FIELDS = new Set<PrefKey>(APPEARANCE_RECORD_KEYS)

/** Do not issue a usage request before the Host confirms that statistics are enabled. */
export let prefs = clampPrefs({ homeStats: false })
const prefsListeners: ((prefs: Prefs) => void)[] = []
const writeListeners: ((patch: Partial<Prefs>) => void)[] = []
/** Whether the preferences on hand came from the form: until then they are the table's defaults. */
let readFromForm = false
let themeEnabled = true

const binding = createSettingsBinding({
  namespace: PACKAGE_NAME,
  adoptForm(value) {
    readFromForm = true
    themeEnabled = value.themeEnabled !== false
    adoptPrefs(presentationPrefs(value))
  },
})

/** Bind the official settings form (engine/src/settings-binding.ts); true once a form is bound. */
export function adoptSettingsForm(ctx: HostContext) {
  return binding.adopt(ctx)
}

/** Stop observing the shared form and discard this generation's choices. */
export function disposePrefsBinding() {
  binding.dispose()
  prefs = clampPrefs({ homeStats: false })
  readFromForm = false
  themeEnabled = true
  footerTakeoverRetired = false
  composerRestyleRetired = false
}

/** Read the preferences from the form, once it carries values. */
export function loadPrefs() {
  binding.read()
}

/** Retired takeovers must reveal the host controls they hid. */
let footerTakeoverRetired = false
export let composerRestyleRetired = false

/** Give the sidebar footer back to the host for the rest of this generation. */
export function retireFooterTakeover() {
  footerTakeoverRetired = true
  document.body.removeAttribute(FOOTER_ATTR)
}

/** Give the composer back to the host for the rest of this generation. */
export function retireComposerRestyle() {
  composerRestyleRetired = true
  document.body.removeAttribute(COMPOSER_ATTR)
}

/** The current preferences (live object; treat as read-only). */
export function readPrefs() {
  return prefs
}

/** Whether the current snapshot has been confirmed by the Host. */
export function prefsFromForm() {
  return readFromForm
}

/** Observe preference changes; returns the unsubscriber. */
export function subscribePrefs(listener: (prefs: Prefs) => void) {
  prefsListeners.push(listener)
  return () => {
    const index = prefsListeners.indexOf(listener)
    if (index !== -1) prefsListeners.splice(index, 1)
  }
}

/** Observe a new gesture before the form can echo its value through an older request. */
export function subscribePrefWrites(listener: (patch: Partial<Prefs>) => void) {
  writeListeners.push(listener)
  return () => {
    const index = writeListeners.indexOf(listener)
    if (index !== -1) writeListeners.splice(index, 1)
  }
}

/** Literal mirrors let the build match stylesheet attributes to writes; cleanup uses the same list (D9). */
interface PrefMirror {
  key: PrefKey
  attr: string
  /** The value to write; a `false` takes the attribute off. */
  value(prefs: Prefs): string | boolean
}

const directMirror = <K extends { [P in PrefKey]: Prefs[P] extends string | boolean ? P : never }[PrefKey], const A extends string>(key: K, attr: A) =>
  ({ key, attr, value: (current: Prefs) => current[key] })

const MIRRORS = [
  directMirror('brand', BRAND_ATTR),
  // The brand area's presence is a stylesheet decision: the row it stands in
  // keeps drawing the sidebar toggle, so the sheet hides the brand alone.
  { key: 'sidebarBrand', attr: SIDEBAR_BRAND_ATTR, value: (prefs: Prefs) => prefs.sidebarBrand ? false : 'off' },
  directMirror('palette', PALETTE_ATTR),
  // Following the brand paints the brand's preset and a reader's scheme paints
  // on top of its base preset; a pinned preset is the token layer of its own,
  // whichever mark stands above it.
  { key: 'paletteColors', attr: PALETTE_CARD_ATTR, value: paletteCardOf },
  directMirror('typeface', TYPEFACE_ATTR),
  directMirror('chatStyle', CHAT_STYLE_ATTR),
  { key: 'mascot', attr: MASCOT_ATTR, value: resolveMascot },
  directMirror('searchStyle', SEARCH_STYLE_ATTR),
  directMirror('sidebarLayout', SIDEBAR_LAYOUT_ATTR),
  directMirror('ongoingIndicator', ONGOING_INDICATOR_ATTR),
  directMirror('ongoingIndicatorSide', ONGOING_SIDE_ATTR),
  directMirror('statsPosition', STATS_POSITION_ATTR),
  directMirror('autoPopover', 'data-olumi-auto-popover'),
  directMirror('contextDisplay', CONTEXT_DISPLAY_ATTR),
  { key: 'contextNumbers', attr: CONTEXT_NUMBERS_ATTR, value: (prefs: Prefs) => prefs.contextNumbers ? 'on' : 'off' },
  { key: 'composerBottomGap', attr: COMPOSER_GAP_ATTR, value: (prefs: Prefs) => prefs.composerBottomGap === COMPOSER_GAP_THEME ? false : prefs.composerBottomGap },
  directMirror('effortAccent', EFFORT_ACCENT_ATTR),
  directMirror('statusMotion', STATUS_MOTION_ATTR),
  { key: 'turnNavPosition', attr: TURN_NAV_POSITION_ATTR, value: (prefs: Prefs) => prefs.turnNavEnabled ? prefs.turnNavPosition : 'off' },
  // The page's scale is this attribute alone; the sheet's `zoom` reads it
  // through the property `projectPageZoomFactor` projects from it, written
  // right after the mirrors below. At 100% the attribute is taken off, and the
  // page keeps the size the system and the host give it.
  {
    key: 'pageZoom',
    attr: PAGE_ZOOM_ATTR,
    value: (prefs: Prefs) => {
      const factor = pageZoomOf(prefs.pageZoom)
      return factor === 1 ? false : pageZoomText(factor)
    },
  },
  {
    key: 'interfaceFontSize',
    attr: INTERFACE_FONT_SIZE_ATTR,
    value: (prefs: Prefs) => {
      const percent = interfaceFontSizeOf(prefs.interfaceFontSize) * 100
      return percent === 100 ? false : String(percent)
    },
  },
  // The background's opacity is this attribute alone; the canvas fills read it
  // through the property `projectBackgroundOpacity` projects from it, written
  // right after the mirrors below. At 100 the attribute is taken off, and the
  // fills keep the opaque canvas they have always painted.
  {
    key: 'backgroundOpacity',
    attr: BACKGROUND_OPACITY_ATTR,
    value: (prefs: Prefs) => {
      const percent = Math.round(backgroundOpacityOf(prefs.backgroundOpacity) * 100)
      return percent === BACKGROUND_OPACITY_MAX ? false : String(percent)
    },
  },
  { key: 'collapseFooter', attr: FOOTER_ATTR, value: (prefs: Prefs) => prefs.collapseFooter && !footerTakeoverRetired },
] as const satisfies readonly PrefMirror[]

/** Every attribute the mirror writes, plus the animation answer `writeMotionAttribute` resolves. */
const MIRROR_ATTRS: readonly string[] = [...MIRRORS.map(mirror => mirror.attr), MOTION_ATTR]

/** The host-theme subscription of the document element's mirror, opened with the first write (core/root-mirror.ts). */
let stopDocumentMarks: (() => void) | null = null

/** Update state even while yielded, but write attributes only while this theme owns the page; notify after mirroring (D74). */
export function adoptPrefs(next: Prefs) {
  prefs = next
  if (pageOwner() === null) {
    const paint = visualPrefs(next, themeEnabled)
    for (const mirror of MIRRORS) {
      const value = mirror.value(paint)
      if (value === false) {
        if (document.body.hasAttribute(mirror.attr)) document.body.removeAttribute(mirror.attr)
      } else {
        const text = String(value)
        if (document.body.getAttribute(mirror.attr) !== text) document.body.setAttribute(mirror.attr, text)
      }
    }
    // After the attribute, which is what it reads: the sheet's half of the page's
    // scale, written here rather than a frame later by the scale watcher.
    projectPageZoomFactor()
    projectInterfaceFontSize()
    for (const area of FONT_AREAS) {
      const px = fontSizePx(area, paint[`${area}FontSize`])
      const attr = `data-dsh-claude-${area}-font-size`
      if (px === null) document.body.removeAttribute(attr)
      else if (document.body.getAttribute(attr) !== String(px)) document.body.setAttribute(attr, String(px))
      writeBodyProperty(`--olumi-${area}-font-size`, px === null ? null : `${px}px`)
    }
    // The canvas fills' opacity rides the same channel: the property is written
    // from the attribute here, like the scale above.
    projectBackgroundOpacity()
    projectCustomTypefaces(paint)
    writeMotionAttribute(next.motion)
    // After the body marks: a rule painting the document reads the copy on
    // <html> (core/root-mirror.ts). The sheet mounts after this call (entry.ts),
    // so the copy stands before the generation's first paint; the host flips its
    // own theme attribute under the same subscription.
    if (stopDocumentMarks === null) stopDocumentMarks = installDocumentMarks()
    else mirrorDocumentMarks()
  }
  notifyAll(prefsListeners, next)
}

/** Take back every attribute adoptPrefs mirrors onto the document: the page goes back to the host (entry.ts). */
export function clearPrefsAttributes() {
  for (const name of MIRROR_ATTRS) document.body.removeAttribute(name)
  // The document element's copy is the same marks, so it goes with them; the
  // host's theme watch belongs to this generation and ends here.
  if (stopDocumentMarks !== null) {
    stopDocumentMarks()
    stopDocumentMarks = null
  }
  clearDocumentMarks()
  writeBodyProperty(PAGE_ZOOM_VAR, null)
  writeBodyProperty(INTERFACE_FONT_SIZE_VAR, null)
  for (const area of FONT_AREAS) {
    document.body.removeAttribute(`data-dsh-claude-${area}-font-size`)
    writeBodyProperty(`--olumi-${area}-font-size`, null)
  }
  writeBodyProperty(BACKGROUND_OPACITY_VAR, null)
  clearCustomTypefaces()
}

/** Whether the operating system asks for reduced motion right now. */
export function systemPrefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * Resolve the animation choice onto the document. Only the two answers the
 * rest of the plugin acts on reach the attribute: a stylesheet cannot rewrite
 * its own media queries, so "always play" has to be a value the rules test.
 */
function writeMotionAttribute(mode: string) {
  const reduced = mode === MOTION_REDUCED || (mode !== MOTION_FULL && systemPrefersReducedMotion())
  const next = reduced ? MOTION_REDUCED : MOTION_FULL
  if (document.body.getAttribute(MOTION_ATTR) !== next) document.body.setAttribute(MOTION_ATTR, next)
}

/**
 * Re-resolve the current choice when the system's own setting flips. The
 * listeners hear about it only when the resolved answer really moved, because
 * features act on that answer rather than reading it lazily (D40).
 */
export function refreshMotionAttribute() {
  if (pageOwner() !== null) return
  const before = document.body.getAttribute(MOTION_ATTR)
  writeMotionAttribute(prefs.motion)
  if (document.body.getAttribute(MOTION_ATTR) !== before) notifyAll(prefsListeners, prefs)
}

/**
 * Re-run everything that asked to hear about the environment without the
 * stored preferences having changed: the other chat plugin appearing or
 * leaving (packages/client/src/shared/peer-plugin.ts, D74).
 */
export function notifyEnvironmentChange() {
  notifyAll(prefsListeners, prefs)
}

/**
 * Whether the skin must hold its animations still, right now. The mascots ask
 * this instead of the media query, which cannot express "always play".
 */
export function motionReduced() {
  const resolved = document.body.getAttribute(MOTION_ATTR)
  if (resolved === MOTION_REDUCED) return true
  if (resolved === MOTION_FULL) return false
  return systemPrefersReducedMotion()
}

/** The setting names one of two supported characters or disables the character entirely. */
export function resolveMascot(current: Prefs) {
  return current.mascot
}

function nextDeletedIds(
  previousDeleted: readonly string[],
  before: readonly string[],
  after: readonly string[],
  readId: (text: string) => string,
) {
  const kept = new Set(after.map(readId))
  const deleted = new Set(previousDeleted.filter(id => !kept.has(id)))
  for (const entry of before) {
    const id = readId(entry)
    if (!kept.has(id)) deleted.add(id)
  }
  return [...deleted]
}

/** Route record edits into the UI overlay so file-defined bases remain immutable. */
export function preferenceWritePatch(patch: Partial<Prefs>, locked: ReadonlySet<PrefKey> = RECORD_FIELDS): Partial<Prefs> {
  const out: Partial<Prefs> = { ...patch }
  const current = readPrefs()
  if (locked.has('paletteSchemes') && patch.paletteSchemes !== undefined) {
    out.paletteSchemeOverrides = patch.paletteSchemes
    out.paletteSchemeDeleted = nextDeletedIds(current.paletteSchemeDeleted, current.paletteSchemes, patch.paletteSchemes, text => parsePaletteScheme(text, PALETTE_PRESETS).id)
    delete out.paletteSchemes
  }
  if (locked.has('paletteColors') && patch.paletteColors !== undefined) {
    out.paletteColorsOverride = patch.paletteColors
    delete out.paletteColors
  }
  return out
}

/** Published namespace revision. A queued write can already have a newer fence. */
export const prefsRevision = binding.revision

/** Save one gesture as a single Host mutation, including palette and font changes. */
export async function savePrefs(patch: Partial<Prefs>, transportFailed?: () => void): Promise<Prefs | null> {
  notifyAll(writeListeners, patch)
  const pending = binding.save(nativePatch(preferenceWritePatch(patch)), transportFailed)
  // Apply held choices before the reader returns to the draft or transcript.
  if (patch.composerMarkdown !== undefined || patch.chatStyle !== undefined || patch.chatDiagrams !== undefined) loadPrefs()
  return await pending ? prefs : null
}
