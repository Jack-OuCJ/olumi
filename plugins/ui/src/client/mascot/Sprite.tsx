/** Shared clipping and image lifetime for the composer and settings. */
import { useCallback } from 'react'
import type { Preferences } from '../../preferences.ts'
import { mascotUrl } from './assets.ts'
import { playSheet, type Playback } from './player.ts'
import type { Action, Character } from './timing.ts'
import css from './mascot.module.css'

/**
 * @param props - One action, with a completion callback for live gestures only.
 * @returns A clip that never carries the last still over to a different character.
 */
export function Sprite({ character, action, motion, report, onEnd }: {
  character: Character
  action: Action
  motion: Preferences['motion']
  report: (state: Playback) => void
  onEnd?: (() => void) | undefined
}) {
  const attach = useCallback((stage: HTMLSpanElement | null) => {
    if (!stage) return
    return playSheet(stage, { character, action, motion, url: mascotUrl(character, action), onEnd }, report)
  }, [character, action, motion, report, onEnd])
  return <span key={character} ref={attach} className={css.clip} aria-hidden="true" />
}
