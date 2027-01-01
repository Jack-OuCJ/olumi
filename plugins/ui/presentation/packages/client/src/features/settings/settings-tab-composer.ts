import * as React from 'react'
import { COMPOSER_SCOPE_OFF } from '../../constants'
import { copy } from './copy'
import type { SettingsGroup, SettingsTab, SettingsView } from './settings-controls'
import type { QuickProvidersHandle } from './quick-providers'

function QuickProviderTrigger({ view, disabled }: { view: SettingsView; disabled: boolean }) {
  const { quickTrigger, prefs: { quickProviders } } = view
  const owner = React.useRef<QuickProvidersHandle | null>(null)
  React.useLayoutEffect(() => {
    const trigger = quickTrigger.current
    if (!trigger || disabled) return
    return () => {
      owner.current?.update(trigger, null)
      owner.current = null
    }
  }, [quickTrigger, disabled])
  React.useLayoutEffect(() => {
    if (quickTrigger.current) owner.current?.update(quickTrigger.current, quickProviders)
  }, [quickTrigger, quickProviders])

  function toggle(last = false) {
    const trigger = quickTrigger.current
    if (!trigger || disabled) return
    const api = view.quickProviderApi()
    owner.current = api
    api?.toggle(trigger, next => view.write({ quickProviders: next }), { selected: quickProviders, last })
  }

  const summary = quickProviders.length ? copy('quickCount', { count: quickProviders.length }) : copy('quickNone')
  return React.createElement('button', {
    type: 'button',
    ref: quickTrigger,
    className: 'dsh-claude-settings-picker',
    disabled,
    'aria-label': `${copy('quickTitle')}: ${summary}`,
    'aria-haspopup': 'menu',
    'aria-expanded': 'false',
    onClick: () => toggle(),
    onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.ctrlKey) return
      if (!['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      if (!event.repeat) toggle(event.key === 'ArrowUp')
    },
  }, summary)
}

/**
 * The settings page's Composer (`composer`) tab: the input restyle, permission
 * and model controls above, and the composer's context meter and live statistics
 * bar below. Feature rows come from their manifests (D76); this tab adds the
 * imperative quick-provider trigger under `modelPicker`.
 */
export function createSettingsComposerTab(): SettingsTab {
  /**
   * The model-picker group's imperative quick-provider sub-row. Folds away with
   * the other `modelPicker` sub-rows while `modelPicker` is off, and dims while
   * the composer restyle itself is off.
   */
  function composerRows(view: SettingsView) {
    const { prefs } = view
    if (!prefs.modelPicker) return []
    const pickerOn = prefs.composerScope !== COMPOSER_SCOPE_OFF
    return [
      view.controls.item(40, 'quickProviders', copy('quickTitle'), copy('quickDesc'),
        React.createElement(QuickProviderTrigger, { view, disabled: !pickerOn }),
        { parent: 'modelPicker', sub: true, disabled: !pickerOn }),
    ]
  }

  function groups(_view: SettingsView): SettingsGroup[] {
    return [
      { id: 'composer', label: () => copy('groupComposer'), rows: composerRows },
      { id: 'statistics', label: () => copy('groupStatistics') },
    ]
  }

  return { id: 'composer', label: () => copy('tabComposer'), groups }
}
