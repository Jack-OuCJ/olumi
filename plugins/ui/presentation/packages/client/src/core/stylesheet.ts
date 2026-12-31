import { adoptPartClasses } from '../../../engine/src/part-classes.ts'
import type { SheetTemplate } from '../../../engine/src/part-classes.ts'
import { hasStandingTemplates, mountStylesheet as mountSheet, mountTemplateStylesheet } from '../../../engine/src/stylesheet.ts'
import { STYLESHEET } from 'virtual:dsh-claude-style/generated'
import { ABSENT_NAME, ACCOUNT_MENU_ATTR, HERO_MENU_ATTR, MORE_MENU_ATTR, PACKAGE_NAME, PART_ATTR, SKIN_PART_MARKS, STAMPED_PARTS, STAMPED_PART_ATTR, STYLE_ID, STYLE_PLUGIN_CSS } from '../constants'

/** Whether this bundle has handed its vocabulary over. */
let handedOver = false

/**
 * Hand the engine the vocabulary a template is finished in (D101, D73), once.
 * The entry does this before the marking pass's first walk, so the host class
 * names that walk meets are known when the sheet is mounted; a sheet mounted
 * on a page the theme has not taken does it for itself.
 */
export function adoptPartVocabulary() {
  if (handedOver) return
  handedOver = true
  adoptPartClasses({
    part: PART_ATTR,
    regions: { account: ACCOUNT_MENU_ATTR, hero: HERO_MENU_ATTR, more: MORE_MENU_ATTR },
    marks: SKIN_PART_MARKS,
    absent: ABSENT_NAME,
    stamp: STAMPED_PART_ATTR,
    stamped: STAMPED_PARTS,
  })
}

/**
 * Mount one of this package's sheets. A template the build left open is
 * finished with the host class names the page shows, and updated incrementally
 * via CSSOM whenever a new one arrives (D101); plain text is mounted as it is.
 * Surface sheets use a separate id so they survive ds-bot's page ownership (D74).
 */
export function mountStylesheet(id = STYLE_ID, sheet: SheetTemplate | string = STYLESHEET, pluginCss = STYLE_PLUGIN_CSS) {
  if (typeof sheet === 'string') return mountSheet({ id, text: sheet, packageName: PACKAGE_NAME, pluginCss })
  adoptPartVocabulary()
  return mountTemplateStylesheet({ id, sheet, packageName: PACKAGE_NAME, pluginCss })
}

/** Allow a subsequent generation to hand its part vocabulary over fresh (D101). */
export function resetPartVocabulary() {
  if (!hasStandingTemplates()) handedOver = false
}
