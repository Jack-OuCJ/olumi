import { BRAND_DEFAULT_PRESETS, CUSTOM_EDGES_ATTR, CUSTOM_PALETTE_ATTR } from '../../constants'
import { writeBodyProperty } from '../../../../engine/src/body-properties.ts'
import { readPrefs, subscribePrefs } from '../../core/prefs'
import { accentHover, accentInk } from '../../shared/contrast'
import { activeScheme } from '../../shared/palette-scheme'
import { oklchSeed } from '../../shared/palette-colours'
import { installBrandSlots } from './brand-slots'
import { BRAND_PROPERTIES, ACCENT_PROPERTY, ACCENT_INK_PROPERTY, ACCENT_HOVER_PROPERTY, CANVAS_LIGHT_PROPERTY, CANVAS_DARK_PROPERTY, TEXT_LIGHT_PROPERTY, TEXT_DARK_PROPERTY, CODE_LIGHT_PROPERTY, CODE_DARK_PROPERTY, LINK_LIGHT_PROPERTY, LINK_DARK_PROPERTY, SIDEBAR_LIGHT_PROPERTY, SIDEBAR_DARK_PROPERTY, BUBBLE_LIGHT_PROPERTY, BUBBLE_DARK_PROPERTY } from './brand-properties'
import { PALETTE_CARDS } from 'virtual:dsh-claude-style/generated'

/**
 * The colours are seeds: the token sheet turns them into the whole palette at
 * runtime (scripts/build/theme-tokens.mjs), which is why they are written as
 * properties rather than resolved here. A seed the scheme does not carry falls
 * back to its base preset's value, so picking one colour keeps the rest of the
 * look.
 *
 * The host's own art inside each seat gives way through brand-slots.ts.
 */

const ATTRIBUTES = [CUSTOM_PALETTE_ATTR, CUSTOM_EDGES_ATTR]

export function install() {
  const body = document.body

  const attribute = (name: string, value: string | null) => {
    if (value === null) body.removeAttribute(name)
    else if (body.getAttribute(name) !== value) body.setAttribute(name, value)
  }
  // Held through the engine: a seed dropped by a replaced style attribute while
  // CUSTOM_PALETTE_ATTR stays would leave every scheme colour, the popover cards'
  // fill among them, resolving to nothing.
  const property = writeBodyProperty

  function apply() {
    const prefs = readPrefs()
    const scheme = activeScheme(prefs)
    const custom = scheme !== undefined
    const card = PALETTE_CARDS.find((entry) => entry.id === (scheme?.base ?? BRAND_DEFAULT_PRESETS[prefs.brand])) ?? PALETTE_CARDS[0]
    const accent = scheme?.accent ?? card.accent
    // Seeds reach the token sheet as relative colours over these properties; a
    // hex seed would lose its hue on a low-chroma canvas (palette-colours.ts).
    const seed = (value: string | undefined | null) => (value === undefined || value === null ? null : oklchSeed(value))
    // A preset's override keeps the sidebar and bubble colours the preset hand-tunes, per appearance, while its background is the preset's own.
    const kept = (appearance: 'light' | 'dark', tuned: { light: string, dark: string } | undefined) =>
      custom && scheme.id === scheme.base && scheme.background?.[appearance] === undefined ? (tuned?.[appearance] ?? null) : null
    attribute(CUSTOM_PALETTE_ATTR, custom ? '' : null)
    property(ACCENT_PROPERTY, custom ? seed(accent) : null)
    const ink = accentInk(accent)
    property(ACCENT_INK_PROPERTY, custom ? ink : null)
    property(ACCENT_HOVER_PROPERTY, custom ? accentHover(accent, ink) : null)
    property(CANVAS_LIGHT_PROPERTY, custom ? seed(scheme.background?.light ?? card.canvas.light) : null)
    property(CANVAS_DARK_PROPERTY, custom ? seed(scheme.background?.dark ?? card.canvas.dark) : null)
    property(TEXT_LIGHT_PROPERTY, custom ? seed(scheme.text?.light ?? card.text.light) : null)
    property(TEXT_DARK_PROPERTY, custom ? seed(scheme.text?.dark ?? card.text.dark) : null)
    // A chip is drawn on the scheme's canvas, so an unpicked colour takes that scheme's own ink.
    property(CODE_LIGHT_PROPERTY, custom ? seed(scheme.code?.light ?? card.code.light) : null)
    property(CODE_DARK_PROPERTY, custom ? seed(scheme.code?.dark ?? card.code.dark) : null)
    // A link seed the scheme does not carry stays unwritten: the token sheet derives the link from the accent.
    property(LINK_LIGHT_PROPERTY, custom ? seed(scheme.link?.light) : null)
    property(LINK_DARK_PROPERTY, custom ? seed(scheme.link?.dark) : null)
    attribute(CUSTOM_EDGES_ATTR, custom ? (scheme.edges ?? card.edges) : null)
    property(SIDEBAR_LIGHT_PROPERTY, kept('light', card.sidebar))
    property(SIDEBAR_DARK_PROPERTY, kept('dark', card.sidebar))
    property(BUBBLE_LIGHT_PROPERTY, kept('light', card.bubble))
    property(BUBBLE_DARK_PROPERTY, kept('dark', card.bubble))
  }

  const offPrefs = subscribePrefs(apply)
  apply()
  const stopSlots = installBrandSlots()

  return () => {
    offPrefs()
    stopSlots()
    for (const name of ATTRIBUTES) body.removeAttribute(name)
    for (const name of BRAND_PROPERTIES) writeBodyProperty(name, null)
  }
}
