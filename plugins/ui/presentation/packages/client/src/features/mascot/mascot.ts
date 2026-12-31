import { MASCOT_CLAUDEGIRL, MASCOT_KNITGIRL, MASCOT_OFF, MASCOT_SCOPE_ALL } from '../../constants'
import { mascotUrl } from '../../../../../../src/client/mascot/assets.ts'
import { readPrefs } from '../../core/prefs'
import { createMascotGirl } from './claude-girl'
import type { HostContext } from '../../../../engine/src/host.ts'
import type { FeatureUi } from '../../core/feature'
import type manifest from './mascot.manifest'

export function install(ctx: HostContext, ui: FeatureUi<typeof manifest>) {
  const players = {
    [MASCOT_CLAUDEGIRL]: createMascotGirl(ctx, ui, MASCOT_CLAUDEGIRL),
    [MASCOT_KNITGIRL]: createMascotGirl(ctx, ui, MASCOT_KNITGIRL),
  }
  let active: (typeof players)[keyof typeof players] | undefined

  function sync() {
    const prefs = readPrefs()
    const { mascot } = prefs
    const next = mascot === MASCOT_OFF || !mascotUrl(mascot, 'idle') ? undefined : players[mascot]
    // The outgoing player must release the shared standing mark before its successor places it.
    if (active !== next) active?.release()
    active = next
    active?.sync(prefs.mascotScope === MASCOT_SCOPE_ALL)
  }

  ui.mascot = {
    sync,
    flightObstacle: () => active === players.knitgirl ? active.standingElement() : null,
    onComposerMount(card, main) {
      if (!main || readPrefs().mascotScope !== MASCOT_SCOPE_ALL) return
      active?.reseat(card)
    },
    onActivity() { active?.onActivity() },
    skipOnContentOnly: true,
  }

  return () => {
    for (const player of Object.values(players)) player.dispose()
    delete ui.mascot
  }
}
