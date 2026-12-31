/** Frame data adapted from dsh-claude-style 38346de5, sheets.ts and knit-girl-frames.json.
 * Copyright (c) 2026 Nwflower (MIT). Artwork is separately licensed and not included.
 */
import type { Preferences } from '../../preferences.ts'

/** Characters with authored sheets, excluding the disabled preference. */
export type Character = Exclude<Preferences['mascot'], 'off'>

type Loop = readonly [first: number, last: number]

function pair(durations: number[], still: number, frames: number, knitStill: number, loop?: Loop, knitLoop?: Loop) {
  return {
    claudegirl: { count: durations.length, still, columns: durations.length, loop, durations },
    knitgirl: { count: frames, still: knitStill, columns: 12, loop: knitLoop, durations: undefined },
  }
}

export const poses = {
  'idle': pair([400, 80, 320, 80, 380, 80, 160, 60, 70, 60, 160, 80, 400], 0, 140, 0),
  'thinking': pair([78, 76, 72, 70, 78, 280, 360, 540, 76, 80, 74, 380, 72, 72, 78, 80], 6, 160, 48, [5, 11], [30, 129]),
  'happy': pair([80, 78, 72, 70, 68, 70, 74, 220, 78, 72, 70, 68, 70, 74, 78, 80], 7, 120, 58, [4, 12], [30, 89]),
  'sleeping': pair([150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150, 150], 0, 180, 30, undefined, [30, 149]),
  'error': pair([80, 74, 70, 68, 68, 72, 220, 70, 70, 70, 80, 76, 72, 72, 76, 80, 82], 6, 120, 58, [4, 11], [30, 89]),
  'typing': pair([80, 78, 74, 72, 82, 76, 74, 80, 76, 74, 80, 200, 72, 74, 78, 360, 78, 74, 72, 80, 72, 74, 78, 80], 7, 160, 58, [4, 19], [35, 124]),
  'music': pair([82, 78, 74, 70, 68, 80, 76, 70, 68, 80, 76, 70, 72, 78, 82], 5, 150, 58, [4, 11], [30, 119]),
  'conducting': pair([82, 80, 76, 72, 70, 68, 74, 82, 74, 68, 68, 72, 80, 74, 70, 74, 78, 82], 7, 150, 58, [4, 13], [30, 119]),
  'building': pair([80, 78, 74, 72, 280, 80, 220, 76, 74, 78, 80, 76, 74, 80, 260, 74, 76, 80, 72, 74, 78, 80], 4, 160, 70, [4, 17], [40, 119]),
  'compacting': pair([80, 78, 74, 72, 220, 74, 76, 80, 220, 70, 72, 76, 80, 74, 72, 76, 80, 300, 76, 72, 70, 78, 72, 74, 78, 80], 14, 180, 83, [4, 21], [40, 139]),
  'notification': pair([80, 78, 74, 72, 82, 70, 78, 70, 82, 70, 78, 70, 82, 70, 78, 220, 76, 210, 72, 74, 78, 80], 6, 150, 58, [4, 17], [30, 119]),
  'waking': pair([420, 110, 120, 520, 160, 420, 300, 90, 240, 80, 500], 10, 170, 113),
  'poke-left': pair([80, 66, 66, 68, 72, 76, 70, 68, 70, 220, 76, 200, 76, 80, 420, 78, 80, 82], 9, 90, 40),
  'poke-right': pair([80, 66, 66, 68, 72, 76, 70, 68, 70, 220, 76, 200, 76, 80, 420, 78, 80, 82], 9, 105, 45),
  'tickle': pair([80, 68, 66, 66, 68, 70, 68, 68, 70, 68, 70, 68, 66, 68, 68, 70, 68, 70, 68, 72, 200, 72, 76, 80, 82], 20, 140, 63),
  'drag-lift': pair([72, 70, 68, 68, 76, 68, 68, 70, 72], 4, 45, 23),
  'drag': pair([80, 76, 72, 70, 68, 74, 80, 72, 70, 78, 72, 68, 70, 74, 78, 80], 7, 120, 48, [4, 10], [30, 89]),
  'drag-land': pair([68, 68, 68, 72, 80, 72, 70, 74, 80], 4, 50, 23),
  'idle-tea': pair([240, 80, 200, 80, 80, 80, 120, 110, 110, 110, 110, 110, 110, 80, 80, 140, 100, 110, 110, 110, 200, 80, 160, 80, 160, 60, 70, 60, 300], 0, 200, 88),
  'idle-fan': pair([240, 80, 200, 70, 70, 120, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 90, 160, 200, 70, 260, 70, 70, 90, 220, 80, 200, 60, 70, 60, 300], 0, 210, 90),
  'idle-hair': pair([240, 80, 80, 80, 80, 160, 90, 100, 100, 100, 200, 80, 80, 80, 200, 60, 120, 120, 120, 200, 60, 300], 0, 150, 70),
  'idle-yawn': pair([240, 90, 80, 120, 140, 360, 200, 80, 160, 300, 200, 200, 160, 160, 300, 160, 300], 0, 210, 75),
  'idle-monocle': pair([240, 80, 300, 200, 200, 200, 300, 90, 90, 200, 200, 120, 90, 110, 110, 260, 300, 80, 80, 200, 60, 70, 60, 300], 0, 230, 105),
  'idle-curtsy': pair([240, 80, 120, 80, 80, 360, 80, 80, 120, 100, 110, 110, 110, 200, 80, 200, 60, 70, 60, 300], 0, 135, 68),
  'idle-macaron': pair([240, 80, 160, 100, 100, 100, 100, 100, 100, 90, 120, 120, 200, 200, 160, 80, 160, 100, 110, 110, 110, 300, 80, 200, 60, 70, 60, 300], 0, 200, 88),
  'idle-butterfly': pair([80, 80, 80, 80, 80, 80, 160, 60, 260, 160, 260, 120, 90, 90, 90, 110, 110, 110, 300, 80, 70, 60, 300], 0, 180, 83),
}

/** Names correspond to the approved sheet basenames. */
export type Action = keyof typeof poses
/** Picker order follows the authored action list. */
export const actions = Object.keys(poses) as Action[]

/**
 * @param character - Selected sheet family.
 * @param action - Requested movement.
 * @param gesture - Use shared lift and landing poses for a live drag, not the full preview strip.
 * @returns Timed entry and repeat ranges, excluding padding in the final row.
 */
export function timeline(character: Character, action: Action, gesture = false) {
  const { count, columns, still, loop, durations } = poses[action][character]
  function phase(first: number, end: number) {
    // Accumulate integer ticks; converting to milliseconds per frame drifts at 60 fps.
    let ticks = 0
    const frames = []
    for (let index = first; index < end; index++) {
      frames.push({ index, offset: ticks })
      ticks += durations ? durations[index]! : 1
    }
    for (const frame of frames) frame.offset /= ticks
    return { frames, duration: durations ? ticks : ticks * 1000 / 60 }
  }
  function ranges() {
    if (gesture && character === 'knitgirl') {
      if (action === 'drag-lift') return [phase(0, still + 1)]
      if (action === 'drag-land') return [phase(13, count)]
      if (action === 'drag' && loop) return [phase(loop[0], loop[1] + 1)]
    }
    return loop ? [phase(0, loop[0]), phase(loop[0], loop[1] + 1)] : [phase(0, count)]
  }
  const phases = ranges()
  return { count, columns, still, phases }
}
