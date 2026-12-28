/** Session-scoped speed contributions to the model menu and composer. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import {
  ModelSpeedIndicator, ModelSpeedOption, ModelSpeedPane, SPEED_PANE, type SpeedDirectoryInjected, type SpeedPaneInjected,
} from './ModelSpeed.tsx'

/**
 * Bind all three speed controls to the composer's model directory.
 * @param scope - Active slot and model directory scope.
 * @param locale - Model speed dictionary namespace.
 */
export function registerModelSpeed(scope: Context, locale: 'olumiModels'): void {
  const models = scope.modelDirectories
  const modelText = scope.locale.bind('model')
  const speedDirectory = (sessionId: SessionId): SpeedDirectoryInjected => {
    const directory = models.directoryFor(sessionId)
    return { hooks: { modelSpeedDirectory: directory.store }, speedSelectable: directory.available }
  }
  scope.slots.inject('conversation.input.model.options', () => scope.slots.register({
    name: 'conversation.input.model.options',
    id: SPEED_PANE,
    locale,
    inject: speedDirectory,
  }, ModelSpeedOption))
  scope.slots.inject('conversation.input.model.pane', () => scope.slots.register({
    name: 'conversation.input.model.pane',
    key: SPEED_PANE,
    locale,
    inject: (sessionId): SpeedPaneInjected => ({
      ...speedDirectory(sessionId),
      modelText,
      select: selection => models.directoryFor(sessionId).select(selection, 'caller'),
    }),
  }, ModelSpeedPane))
  scope.slots.inject('conversation.input.right', () => scope.slots.register({
    name: 'conversation.input.right',
    id: SPEED_PANE,
    locale,
    inject: speedDirectory,
  }, ModelSpeedIndicator))
}
