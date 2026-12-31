import { CLAUDE_GIRL_FRAME_MS, CLAUDE_GIRL_SHEETS, KNIT_GIRL_FRAME_MS, KNIT_GIRL_SHEETS } from './sheets'
import { createMascotPlayer } from './mascot-player'
import { createRoutedSheetAdapter } from './routed-sheets'
import { MASCOT_CLAUDEGIRL, MASCOT_KNITGIRL } from '../../constants'
import type { HostContext } from '../../../../engine/src/host.ts'
import type { FeatureUi } from '../../core/feature'
import type manifest from './mascot.manifest'

export function createMascotGirl(ctx: HostContext, ui: FeatureUi<typeof manifest>, name: typeof MASCOT_CLAUDEGIRL | typeof MASCOT_KNITGIRL) {
  const knit = name === MASCOT_KNITGIRL
  return createMascotPlayer(ctx, ui, {
    name,
    sheets: knit ? KNIT_GIRL_SHEETS : CLAUDE_GIRL_SHEETS,
    frameMs: knit ? KNIT_GIRL_FRAME_MS : CLAUDE_GIRL_FRAME_MS,
    extras: ['idle-tea', 'idle-fan', 'idle-hair', 'idle-butterfly', 'idle-macaron', 'idle-curtsy', 'idle-monocle'],
    doze: 'idle-yawn',
    createSheets: createRoutedSheetAdapter(name),
  })
}
