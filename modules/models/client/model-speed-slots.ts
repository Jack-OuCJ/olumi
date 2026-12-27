/** Session-scoped speed contributions to the model menu and composer. */

import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { modelSelectable } from './directory.ts'
import {
  ModelSpeedIndicator, ModelSpeedOption, ModelSpeedPane, SPEED_PANE, type SpeedDirectoryInjected, type SpeedPaneInjected,
} from './ModelSpeed.tsx'

/**
 * Bind all three speed controls to the composer's model directory.
 * @param scope - Active slot and model directory scope.
 * @param locale - Model selection dictionary namespace.
 */
export function registerModelSpeed(scope: Context, locale: 'model'): void {
  const models = scope.modelDirectories
  const sessions = scope.sessions
  const speedDirectory = (sessionId: SessionId): SpeedDirectoryInjected => ({
    hooks: { modelSpeedDirectory: models.directoryFor(sessionId).store },
    speedSelectable: modelSelectable(sessions.subagentAddress(sessionId)),
  })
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
      select: selection => models.directoryFor(sessionId).select(selection),
    }),
  }, ModelSpeedPane))
  scope.slots.inject('conversation.input.right', () => scope.slots.register({
    name: 'conversation.input.right',
    id: SPEED_PANE,
    locale,
    inject: speedDirectory,
  }, ModelSpeedIndicator))
}
