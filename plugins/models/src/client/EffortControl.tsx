/** Reasoning preview and speed feedback for a single catalog route. */
// Load the Session augmentations before the catalog's projected types.
import type {} from '@deepseek-ai/dsh-agent/types'
import { memo, useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type RefObject } from 'react'
import type { ModelCatalogModel, ModelReasoningEffort } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { IconChevronRightOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import css from './ModelSpeed.module.css'

type Speed = NonNullable<ModelCatalogModel['speeds']>[number]

/**
 * Shared footer and panel symbol. The standard tier has no footer glyph.
 * @param props - Displayed tier and icon size.
 * @returns An outline, single or double bolt.
 */
export function Bolt({ speed, size }: { speed: Speed; size: 13 | 16 }) {
  return <svg className={css.bolt} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"
    fill={speed === 'standard' ? 'none' : 'currentColor'} stroke="currentColor" strokeLinejoin="round" strokeWidth="1.6"
    data-model-speed={speed}>
    {speed === 'ultrafast' ? <g transform="translate(-1.6 -.8) scale(.8)">
      <path d="M4.6 17.4 15 5.3c1.2-1.4 3.3-.3 2.9 1.4L16.6 12h6.5c1.6 0 2.3 1.8 1.3 3L13.5 27.5c-1.1 1.4-3.2.3-2.8-1.4l1.3-5.5H6.1c-1.9 0-2.7-1.8-1.5-3.2Z" stroke="none" />
      <path d="m20.6 6.3.8-.9c.6-.7 1.7-.2 1.5.7L21.3 13h7c.9 0 1.3 1 .7 1.7L18.4 26.8" fill="none" strokeWidth="2.1" />
    </g> : <path d="M13 2 4 14h7l-1 8 10-13h-8z" />}
  </svg>
}

const layers = [
  { rate: 51, radius: .75, opacity: .5, y: [8, 19, 14, 6, 21, 12, 16, 5, 10, 18, 7, 13] },
  { rate: 78, radius: 1.05, opacity: .62, y: [16, 7, 12, 18, 5, 13, 19, 9, 15, 6, 11] },
  { rate: 105, radius: 1.35, opacity: .94, y: [7, 16, 10, 20, 6, 13, 18, 8, 15, 11] },
]

const Flow = memo(function Flow({ speed }: { speed: Speed }) {
  const id = useId()
  return <span aria-hidden="true" className={css.flow} data-speed={speed}>
    {layers.map(({ rate, radius, opacity, y }) => {
      const pattern = `${id}-${rate}`
      const style: CSSProperties & Record<'--period', string> = { '--period': `${288 / rate}s` }
      return <svg key={rate} viewBox="0 0 1152 26" width="1152" height="26" style={style}>
        <defs><pattern id={pattern} patternUnits="userSpaceOnUse" width="288" height="26">
          {y.map((cy, i) => <circle key={cy} cx={(i + .5) * 288 / y.length + Math.sin(i * 4.2 + rate) * 8}
            cy={cy} r={radius} opacity={opacity * (1 - .17 * (i % 3))} />)}
        </pattern></defs>
        <rect width="1152" height="26" fill={`url(#${pattern})`} />
      </svg>
    })}
  </span>
})

interface EffortProps {
  steps: readonly ModelReasoningEffort[]
  index: number
  speed: Speed
  next: Speed | undefined
  disabled: boolean
  speedDisabled: boolean
  model: string
  label: string
  t: TranslateNS<'olumiModels'>
  modelRef: RefObject<HTMLButtonElement | null>
  browse: () => void
  cycle: (speed: Speed) => void
  commit: (effort: string) => void
}

/**
 * Keep speed edits independent of the real, ordered reasoning ladder.
 * @param props - Current selection and Session-bound operations.
 * @returns The dialog summary, omitting unsupported controls.
 */
export function EffortControl({
  steps, index, speed, next, disabled, speedDisabled, model, label, t, modelRef, browse, cycle, commit,
}: EffortProps) {
  const knob = useRef<HTMLSpanElement>(null)
  const drag = useRef<{ track: HTMLElement; id: number; start: number; x: number; step: number; moving: boolean } | null>(null)
  const [preview, setPreview] = useState<number | null>(null)
  const end = steps.length - 1
  const clamp = (x: number) => Math.max(0, Math.min(end, x))
  const position = preview ?? index
  const at = Math.round(position)
  const level = steps[at]
  const ratio = Math.max(position, 0) / Math.max(end, 1)
  const style: CSSProperties & Record<'--knob', string> = { '--knob': `calc(${ratio * 100}% + ${14 - 28 * ratio}px)` }
  const action = next && t('speed.next', { speed: t(`speed.${speed}`), next: t(`speed.${next}`) })
  function cancel() {
    const held = drag.current
    if (!held) return
    drag.current = null
    if (held.track.hasPointerCapture(held.id)) held.track.releasePointerCapture(held.id)
    setPreview(null)
  }
  useEffect(() => {
    if (disabled) cancel()
    window.addEventListener('blur', cancel)
    return () => { window.removeEventListener('blur', cancel) }
  }, [disabled])
  function start(event: PointerEvent<HTMLDivElement>) {
    if (disabled || drag.current || event.button !== 0 || !event.isPrimary) return
    const track = event.currentTarget
    track.focus({ preventScroll: true })
    const box = track.getBoundingClientRect()
    const thumb = knob.current?.getBoundingClientRect()
    const inset = (thumb?.width || 28) / 2
    const step = (box.width - inset * 2) / end
    if (step <= 0) return
    const moving = event.target === knob.current
    const center = moving && thumb ? thumb.left + inset : event.clientX
    const start = clamp((center - box.left - inset) / step)
    track.setPointerCapture(event.pointerId)
    drag.current = { track, id: event.pointerId, start, x: event.clientX, step, moving }
    setPreview(moving ? start : Math.round(start))
  }
  function follow(event: PointerEvent<HTMLDivElement>, finish: boolean) {
    const held = drag.current
    if (!held || event.pointerId !== held.id) return
    const dx = event.clientX - held.x
    if (Math.abs(dx) >= 3) held.moving = true
    const value = held.moving ? clamp(held.start + dx / held.step) : Math.round(held.start)
    if (!finish) { setPreview(value); return }
    cancel()
    const target = Math.round(value)
    const step = steps[target]
    if (!disabled && target !== index && step) commit(step.id)
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Escape' && drag.current) {
      event.preventDefault()
      event.stopPropagation()
      cancel()
      return
    }
    if (disabled || drag.current) return
    let target: number
    switch (event.key) {
      case 'ArrowLeft': case 'ArrowDown': target = clamp(index - 1); break
      case 'ArrowRight': case 'ArrowUp': target = clamp(index + 1); break
      case 'Home': target = 0; break
      case 'End': target = end; break
      default: return
    }
    event.preventDefault()
    event.stopPropagation()
    const step = steps[target]
    if (target !== index && step) commit(step.id)
  }
  return <div className={css.summary}>
    {next && <button type="button" className={css.speed} aria-label={action} title={action} aria-disabled={disabled || speedDisabled}
      onClick={() => { if (!disabled && !speedDisabled) cycle(next) }}><Bolt speed={speed} size={16} /></button>}
    <button ref={modelRef} type="button" className={css.model} aria-label={t('list.open', { model })} onClick={browse}>
      {level && <span className={css.grade} key={level.id}>{level.name}</span>}
      <span className={css.modelRow}><span className={css.name}>{model}</span><IconChevronRightOutlineRegular size={11} /></span>
    </button>
    {steps.length > 1 && <div role="slider" className={css.track} tabIndex={0} style={style} aria-disabled={disabled}
      data-dragging={preview !== null && drag.current?.moving} onKeyDown={keyDown} onBlur={cancel} onPointerDown={start}
      onPointerMove={(event) => { follow(event, false) }} onPointerUp={(event) => { follow(event, true) }}
      onPointerCancel={(event) => { if (drag.current?.id === event.pointerId) cancel() }}
      onLostPointerCapture={(event) => { if (drag.current?.id === event.pointerId) cancel() }}
      aria-label={label} aria-valuemin={1} aria-valuemax={steps.length} aria-valuenow={Math.max(at, 0) + 1} aria-valuetext={level?.name}>
      <span className={css.rail}>
        <span className={css.fill}><Flow speed={speed} /></span>
        <span className={css.ticks}>{steps.map((step, i) => <i key={step.id} data-passed={i < position} />)}</span>
      </span>
      <span className={css.knob} ref={knob} />
    </div>}
  </div>
}
