import { actions, poses } from '../../../../../../src/client/mascot/timing.ts'

// Both previews and the live player use the same authored frames, including
// the still pose, inclusive loop endpoints and unpadded last row.
export const CLAUDE_GIRL_FRAME_MS = 100
export const KNIT_GIRL_FPS = 60
export const KNIT_GIRL_FRAME_MS = 1000 / KNIT_GIRL_FPS

function sheet({ count, columns, still, loop }: typeof poses.idle.knitgirl | typeof poses.idle.claudegirl) {
  return { frames: count, columns, still, loop: loop && [...loop], box: [0, 0, 69, 66] }
}

export const CLAUDE_GIRL_SHEETS = Object.fromEntries(actions.map(key => {
  const pose = poses[key].claudegirl
  return [key, { ...sheet(pose), durs: pose.durations }]
}))
export const KNIT_GIRL_SHEETS = Object.fromEntries(actions.map(key => [key, sheet(poses[key].knitgirl)]))
