/** Stay in the input dock's normal flow, outside the editor and all toolbar hit targets. */
import type {} from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useCallback, useRef, useState, type PointerEvent } from 'react'
import type { Preferences } from '../../preferences.ts'
import { Button } from '../components/index.ts'
import type { PreferenceStore } from '../settings/preferences.ts'
import { Sprite } from './Sprite.tsx'
import type { Playback } from './player.ts'
import type { Action, Character } from './timing.ts'
import css from './mascot.module.css'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'olumi.mascot': Character | 'hint'
  }
}

type Locale = PropsLocale<'olumi.mascot'>
type Dock = PropsRuntime<'conversation.input.dock'> & Locale & InjectFace<{
  hooks: { preferences: Pick<PreferenceStore, 'getSnapshot' | 'subscribe'> }
}>

function activity({ session, input }: Dock): Action {
  if (session.promptError || session.openError || session.lastAgentError) return 'error'
  if (input.phase === 'sending' || session.running) return 'thinking'
  if (input.queue.length) return 'notification'
  return input.draft ? 'typing' : 'idle'
}

/**
 * @param props - Host-owned draft and session, plus the current preference source.
 * @returns An independently removable dock entry; no editor state is retained here.
 */
export function ComposerMascot(props: Dock) {
  const character = props.usePreferences(prefs => prefs.mascot)
  const motion = props.usePreferences(prefs => prefs.motion)
  if (character === 'off') return null
  return <Interaction key={`${props.sessionId}:${character}`} character={character} motion={motion}
    t={props.t} activity={activity(props)} />
}

type Gesture = 'drag-lift' | 'drag' | 'drag-land' | 'poke-left' | 'poke-right' | 'tickle'
type Pointer = PointerEvent<HTMLButtonElement>

function Interaction({ character, motion, t, activity }: Locale & {
  character: Character
  motion: Preferences['motion']
  activity: Action
}) {
  const [visible, setVisible] = useState(false)
  const [gesture, setGesture] = useState<Gesture>()
  const pointer = useRef<{ id: number; x: number; y: number; moved: boolean } | null>(null)
  const report = useCallback((state: Playback) => {
    if (state === 'playing' || state === 'still') setVisible(true)
    if (state === 'unavailable') setGesture(undefined)
  }, [])
  const end = useCallback(() => {
    setGesture(current => current === 'drag-lift' ? 'drag' : undefined)
  }, [])
  function start(event: Pointer) {
    if (event.button !== 0 || pointer.current) return
    event.currentTarget.setPointerCapture(event.pointerId)
    pointer.current = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
  }
  function move(event: Pointer) {
    const origin = pointer.current
    if (!origin || origin.id !== event.pointerId) return
    const x = event.clientX - origin.x
    const y = event.clientY - origin.y
    if (!origin.moved) {
      if (Math.hypot(x, y) < 4) return
      origin.moved = true
      setGesture('drag-lift')
    }
    // Remain inside the dock's side padding and stack gap even on large touch movements.
    event.currentTarget.style.setProperty('--olumi-pull-x', `${Math.round(12 * Math.tanh(x / 36))}px`)
    event.currentTarget.style.setProperty('--olumi-pull-y', `${Math.round(2 * Math.tanh(y / 8)) - 2}px`)
  }
  function release(event: Pointer) {
    const origin = pointer.current
    if (!origin || origin.id !== event.pointerId) return
    pointer.current = null
    event.currentTarget.style.removeProperty('--olumi-pull-x')
    event.currentTarget.style.removeProperty('--olumi-pull-y')
    if (origin.moved) setGesture('drag-land')
    else if (event.type === 'pointerup') {
      const rect = event.currentTarget.getBoundingClientRect()
      setGesture(origin.x < rect.left + rect.width / 2 ? 'poke-left' : 'poke-right')
    }
  }
  return <div className={css.seat} hidden={!visible}>
    <Button className={css.handle} aria-label={t(character)} title={t('hint')} data-motion={motion}
      onPointerDown={start} onPointerMove={move} onPointerUp={release}
      onPointerCancel={release} onLostPointerCapture={release}
      onClick={event => { if (event.detail === 0 && !pointer.current) setGesture('tickle') }}>
      <Sprite character={character} action={gesture ?? activity} motion={motion} report={report} onEnd={gesture && end} />
    </Button>
  </div>
}
