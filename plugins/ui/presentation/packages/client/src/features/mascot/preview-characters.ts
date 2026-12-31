import { mascotUrl } from '../../../../../../src/client/mascot/assets.ts'
import { MASCOT_CLAUDEGIRL, MASCOT_KNITGIRL } from '../../constants'
import { CLAUDE_GIRL_FRAME_MS, CLAUDE_GIRL_SHEETS, KNIT_GIRL_FRAME_MS, KNIT_GIRL_SHEETS } from './sheets'
import type { CopyKey } from './copy'
import type { MascotName, MascotSheet } from './mascot-player'

interface Character {
  labelKey: CopyKey
  sheets: Record<string, MascotSheet>
  frameMs: number
  gutter: number
  cardPx: number
  actionPx: number
}

const girlSize = { gutter: 0, cardPx: 1, actionPx: 3 }

export const characters: Record<MascotName, Character> = {
  [MASCOT_CLAUDEGIRL]: {
    labelKey: 'mascotClaudeGirl', sheets: CLAUDE_GIRL_SHEETS,
    frameMs: CLAUDE_GIRL_FRAME_MS, ...girlSize,
  },
  [MASCOT_KNITGIRL]: {
    labelKey: 'mascotKnitGirl', sheets: KNIT_GIRL_SHEETS,
    frameMs: KNIT_GIRL_FRAME_MS, ...girlSize,
  },
}

export function previewStrip(id: MascotName, action: string, cellPx: number) {
  const { sheets, frameMs, gutter } = characters[id]
  const sheet = sheets[action]
  const columns = sheet.columns ?? 8
  const width = (sheet.box[2] + gutter * 2) * columns * cellPx
  const height = (sheet.box[3] + gutter * 2) * Math.ceil(sheet.frames / columns) * cellPx
  return {
    id, sheet, frameMs, gutter, cellPx, width, height, body: mascotUrl(id, action),
  }
}

export const cards = (Object.keys(characters) as MascotName[]).map(id => previewStrip(id, 'idle', characters[id].cardPx))
