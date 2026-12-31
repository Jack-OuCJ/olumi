/** Document-relative DSH package asset references; source and public builds have no sheets. */
declare const __OLUMI_MASCOT_URLS__: Readonly<Record<string, string>>

/**
 * @param character - Selected character.
 * @param action - Original sheet basename without the PNG suffix.
 * @returns The authorized URL, or undefined when the sheet is unavailable.
 */
export function mascotUrl(character: 'claudegirl' | 'knitgirl', action: string): string | undefined {
  if (typeof __OLUMI_MASCOT_URLS__ === 'undefined') return undefined
  return __OLUMI_MASCOT_URLS__[`${character}/${action}`]
}
