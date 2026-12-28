/** Keep hidden macOS panels mounted without delaying right-column changes. */
import type { PanelTransitions } from '@deepseek-ai/dsh-client-ui-layout/client'

/** Drawers retain their own motion on macOS. */
export const panelTransitions: PanelTransitions = {
  resolve: ({ darwin, drawer, rightChanged }) => ({
    instant: rightChanged || (darwin && !drawer),
    retainHidden: darwin,
  }),
}
