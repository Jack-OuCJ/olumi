import * as React from 'react'
import { PREFS } from '../../constants'
import { FONT_LIMITS, fontSizePx, interfaceFontSizeOf, type FontArea } from '../../shared/interface-font-size'
import type { SettingsView } from './settings-controls'
import { copy } from './copy'
import { useSaveAction } from './save-action'

type Props = Pick<SettingsView, 'prefs'> & {
  area: FontArea
  row(...args: Parameters<SettingsView['controls']['row']>): React.ReactElement
}

function inheritedSize(area: FontArea, prefs: Props['prefs']) {
  if (area === 'chat' || area === 'code') {
    const style = getComputedStyle(document.documentElement)
    const body = Number.parseFloat(style.getPropertyValue('--dsh-content-font-size')) || 14
    if (area === 'chat') return body
    if (prefs.chatStyle === 'classic') return body - 1
    return Number.parseFloat(style.getPropertyValue('--dsh-code-font-size')) || 11
  }
  return Math.round(13 * interfaceFontSizeOf(prefs.interfaceFontSize))
}

/** Preview each input locally; only a committed range change writes the host form. */
export function FontSizeRow({ area, prefs, row }: Props) {
  const field = `${area}FontSize` as const
  const label = copy(field)
  const { min, max } = FONT_LIMITS[area]
  const saved = fontSizePx(area, prefs[field]) ?? inheritedSize(area, prefs)
  const [draft, setDraft] = React.useState<number | null>(null)
  const px = draft ?? saved
  const save = useSaveAction()
  const reset = PREFS[field].default
  function submit(value: string) {
    const candidate = fontSizePx(area, value) ?? inheritedSize(area, prefs)
    setDraft(candidate)
    void save.run(() => ({
      patch: { [field]: value },
      accepted: () => setDraft(current => current === candidate ? null : current),
    }), 'scalar')
  }
  const slider = React.useRef<HTMLInputElement>(null)
  React.useLayoutEffect(() => {
    const element = slider.current!
    const commit = () => {
      if (element.valueAsNumber !== saved || save.busy) submit(element.value)
      else { save.dismiss(); setDraft(null) }
    }
    element.addEventListener('change', commit)
    return () => element.removeEventListener('change', commit)
  })

  return row(field, label,
    React.createElement('span', {
      className: 'dsh-claude-size-sample', 'aria-hidden': true,
      style: { fontSize: px, fontFamily: area === 'code' ? 'var(--dsh-claude-font-code)' : undefined },
    }, copy(`${area}Sample`)),
    React.createElement('div', { className: 'dsh-claude-size-controls', 'aria-busy': save.busy },
      React.createElement('input', {
        ref: slider, type: 'range', min, max, value: px, className: 'dsh-claude-settings-zoom-range',
        'aria-label': copy('fontSizeLabel', { area: label }), 'aria-valuetext': `${px} px`,
        style: { '--dsh-claude-zoom-share': `${100 * (px - min) / (max - min)}%` } as React.CSSProperties,
        onInput: (event: React.FormEvent<HTMLInputElement>) => setDraft(event.currentTarget.valueAsNumber),
        onPointerCancel: () => setDraft(null),
      }),
      React.createElement('output', null, `${px} px`),
      React.createElement('button', {
        type: 'button', className: 'dsh-claude-settings-zoom-reset',
        disabled: save.busy || (draft === null && prefs[field] === reset),
        'aria-label': copy('typefaceResetRole', { role: copy('fontSizeLabel', { area: label }) }),
        onClick: () => submit(reset),
      }, copy('pageZoomReset')),
      save.error),
    { mark: field })
}
