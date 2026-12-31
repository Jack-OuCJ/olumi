/** The preview is intentionally not connected to the settings writer. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import type { Preferences } from '../../preferences.ts'
import { Button, Select, SettingsRow } from '../components/index.ts'
import type { SettingsLocale } from '../settings/locales.ts'
import { Sprite } from './Sprite.tsx'
import type { Playback } from './player.ts'
import { actions, type Action, type Character } from './timing.ts'
import css from './mascot.module.css'

type PreviewProps = PropsLocale<SettingsLocale> & Pick<Preferences, 'mascot' | 'motion'>

/**
 * @param props - Current defaults; opening the preview never enables a disabled composer mascot.
 * @returns A settings row with a local character and action picker.
 */
export function MascotPreview(props: PreviewProps) {
  return <PreviewRow key={props.mascot} {...props} />
}

function PreviewRow({ t, mascot, motion }: PreviewProps) {
  const [open, setOpen] = useState(false)
  return <SettingsRow label={t('previewActions')} description={t('previewHint')}>
    <Button size="sm" variant="outline" aria-expanded={open} onClick={() => { setOpen(!open) }}>
      {t(open ? 'previewClose' : 'previewOpen')}
    </Button>
    {open && <Gallery t={t} mascot={mascot} motion={motion} />}
  </SettingsRow>
}

function Gallery({ t, mascot, motion }: PreviewProps) {
  const [character, setCharacter] = useState<Character>(mascot === 'off' ? 'knitgirl' : mascot)
  const [action, setAction] = useState<Action>('idle')
  const [state, report] = useState<Playback>('loading')
  const characters = ['claudegirl', 'knitgirl'] as const
  return <>
    <Select label={t('previewCharacter')} value={character}
      options={characters.map(value => ({ value, label: t(value) }))}
      onChange={next => { if (next === 'claudegirl' || next === 'knitgirl') setCharacter(next) }} />
    <Select label={t('previewAction')} value={action}
      options={actions.map(value => ({ value, label: t(`action.${value}`) }))}
      onChange={next => {
        const selected = actions.find(value => value === next)
        if (selected) setAction(selected)
      }} />
    <Sprite character={character} action={action} motion={motion} report={report} />
    {state !== 'playing' && <span role="status" className={css.note}>
      {state === 'loading' && t('previewLoading')}
      {state === 'unavailable' && t('previewUnavailable')}
      {state === 'still' && t('previewStill')}
    </span>}
  </>
}
