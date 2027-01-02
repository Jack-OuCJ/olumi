/** Bind the product picker to the same Session directory used by /model. */
import type { Context } from '@deepseek-ai/cordis'
import { ModelPicker, type PickerInjected } from './ModelSpeed.tsx'

/**
 * Mount only for the lifetime of the host's model entry.
 * @param scope - Active slot and model directory scope.
 * @param locale - Model controls dictionary.
 */
export function registerModelSpeed(scope: Context, locale: 'olumiModels'): void {
  const models = scope.modelDirectories
  const modelText = scope.locale.bind('model')
  scope.slots.inject('conversation.input.model.picker', () => scope.slots.register({
    name: 'conversation.input.model.picker', locale,
    inject: (sessionId): PickerInjected => {
      const directory = models.directoryFor(sessionId)
      return {
        hooks: { directory: directory.store }, modelText,
        groupsFor: groups => models.pickerGroups(groups),
        load: () => {
          if (directory.available) void directory.load().catch(() => { /* The directory publishes load failures. */ })
        },
        reload: () => models.refreshCatalog(),
        select: selection => directory.select(selection, 'caller'),
      }
    },
  }, ModelPicker))
}
