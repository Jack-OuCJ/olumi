import * as React from 'react'
import { PREFS } from '../../constants'
import { copy } from './copy'
import type { SettingsGroup, SettingsTab, SettingsView } from './settings-controls'

function resetTaskCard({ write, pending }: SettingsView) {
  return React.createElement('button', {
    type: 'button', className: 'dsh-claude-settings-zoom-reset', 'aria-label': copy('taskCardResetLabel'),
    disabled: pending?.('taskCardMode') || pending?.('taskCardFontSize') || pending?.('taskCardAutoCollapse'),
    onClick: () => write({
      taskCardMode: PREFS.taskCardMode.default,
      taskCardFontSize: PREFS.taskCardFontSize.default,
      taskCardAutoCollapse: PREFS.taskCardAutoCollapse.default,
    }),
  }, copy('taskCardReset'))
}

function taskCardRows({ controls, prefs, write }: SettingsView) {
  const mode = prefs.taskCardMode
  const disabled = mode === 'hidden'
  const modes = PREFS.taskCardMode.values.map(value => ({ value, label: copy(`taskCard_${value}`) }))
  const sizes = PREFS.taskCardFontSize.values
  const index = sizes.indexOf(prefs.taskCardFontSize)
  function step(delta: -1 | 1) {
    const size = sizes[index + delta]
    return React.createElement('button', {
      type: 'button', className: 'dsh-claude-settings-button', disabled: disabled || size === undefined,
      'aria-label': copy(delta < 0 ? 'taskCardSmaller' : 'taskCardLarger'),
      onClick: () => write({ taskCardFontSize: size }),
    }, delta < 0 ? '−' : '+')
  }
  return [
    controls.item(10, 'taskCardMode', copy('taskCardMode'), copy(`taskCardHint_${mode}`),
      controls.segment(modes, mode, taskCardMode => write({ taskCardMode })), { labels: modes.map(option => option.label) }),
    controls.item(20, 'taskCardFontSize', copy('taskCardFontSize'), copy('taskCardFontSizeDesc'),
      React.createElement('div', { className: 'dsh-claude-settings-inline-control' },
        step(-1), React.createElement('output', null, `${prefs.taskCardFontSize} px`), step(1)),
      { parent: 'taskCardMode', disabled }),
    controls.item(30, 'taskCardAutoCollapse', copy('taskCardAutoCollapse'), copy('taskCardAutoCollapseDesc'),
      controls.toggle(prefs.taskCardAutoCollapse, taskCardAutoCollapse => write({ taskCardAutoCollapse }), disabled),
      { parent: 'taskCardMode', disabled }),
  ]
}

export function createSettingsConversationTab(): SettingsTab {
  function groups(_view: SettingsView): SettingsGroup[] {
    return [
      { id: 'conversation-header', label: () => copy('groupConversationHeader') },
      { id: 'task-card', label: () => copy('groupTaskCard'), action: resetTaskCard, rows: taskCardRows },
      { id: 'conversation', label: () => copy('groupConversation') },
    ]
  }

  return { id: 'conversation', label: () => copy('tabConversation'), groups }
}
