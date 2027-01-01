import { INTERFACE_FONT_SIZE_ATTR, INTERFACE_FONT_SIZE_MAX, INTERFACE_FONT_SIZE_MIN, INTERFACE_FONT_SIZE_VAR, PREFS } from '../constants'
import { clampedPercentFactor, projectPercentAttribute } from './percent-projection'

/** The ordinary interface text's scale, clamped to the setting's range. */
export const interfaceFontSizeOf = (stored: string) => clampedPercentFactor(stored, INTERFACE_FONT_SIZE_MIN, INTERFACE_FONT_SIZE_MAX, true)

/** The stored percentage as the settings control shows it. */
export const interfaceFontSizePercent = (stored: string) => Math.round(interfaceFontSizeOf(stored) * 100)

/** Project the preference mirror into the custom property ordinary interface text reads. */
export const projectInterfaceFontSize = () => projectPercentAttribute(INTERFACE_FONT_SIZE_ATTR, INTERFACE_FONT_SIZE_VAR, interfaceFontSizeOf)

/** Pixel overrides apply only to the named surface, never to the page root's font. */
export const FONT_AREAS = ['chat', 'composer', 'sidebar', 'toolbar', 'code'] as const
export type FontArea = typeof FONT_AREAS[number]

export const FONT_LIMITS = {
  chat: { min: 10, max: 22 },
  composer: { min: 12, max: 22 },
  // Include the inherited 13px at 160% and classic code at the host's 10px minimum.
  sidebar: { min: 10, max: 21 },
  toolbar: { min: 10, max: 21 },
  code: { min: 9, max: 22 },
}

/** Return null for inherited sizes, including malformed settings from a file. */
export function fontSizePx(area: FontArea, stored: string): number | null {
  const { min, max } = FONT_LIMITS[area]
  const value = Number(stored)
  if (Number.isInteger(value) && value >= min && value <= max) return value
  return Number(PREFS[`${area}FontSize`].default) || null
}
