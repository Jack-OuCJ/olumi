/** One mounted sheet owns its pending download, system preference listener and animations. */
import type { Preferences } from '../../preferences.ts'
import { timeline, type Action, type Character } from './timing.ts'

/** A failed replacement can still have a visible, stationary previous image. */
export type Playback = 'loading' | 'playing' | 'still' | 'unavailable'

interface Request {
  character: Character
  action: Action
  motion: Preferences['motion']
  url: string | undefined
  /** Live gestures hand control back to the composer; previews repeat. */
  onEnd?: (() => void) | undefined
}

/**
 * @param stage - Clip for a single character, retained across its action changes.
 * @param request - Selected action and its approved URL, if available.
 * @param report - Current status for the preview or composer.
 * @returns Stop playback before replacing the action or removing the clip.
 */
export function playSheet(stage: HTMLElement, request: Request, report: (state: Playback) => void) {
  const { character, action, motion, url, onEnd } = request
  if (!url) {
    report('unavailable')
    return () => {}
  }
  const image = new Image()
  const media = motion === 'system' ? window.matchMedia?.('(prefers-reduced-motion: reduce)') : undefined
  const { count, columns, still, phases } = timeline(character, action, !!onEnd)
  const once = !!onEnd && action !== 'drag'
  const animations: Animation[] = []
  let timeout: number | undefined
  function transform(index: number) {
    return `translate(${-69 * (index % columns)}px, ${-66 * Math.floor(index / columns)}px)`
  }
  function stop() {
    window.clearTimeout(timeout)
    for (const animation of animations.splice(0)) animation.cancel()
  }
  function play() {
    stop()
    if (motion === 'off' || media?.matches || !image.animate) {
      report('still')
    } else {
      let delay = 0
      for (const [i, { frames, duration }] of phases.entries()) {
        const keyframes = frames.map(({ index, offset }) => ({ transform: transform(index), offset, easing: 'steps(1)' }))
        const repeat = !once && i === phases.length - 1
        animations.push(image.animate(keyframes, { duration, delay, iterations: repeat ? Infinity : 1 }))
        delay += duration
      }
      report('playing')
    }
    if (once) timeout = window.setTimeout(onEnd, phases[0]!.duration)
  }
  report('loading')
  image.alt = ''
  image.draggable = false
  image.width = columns * 69
  image.height = Math.ceil(count / columns) * 66
  // Cancelling the animations restores this pose even while the next image is decoding.
  image.style.transform = transform(still)
  image.onload = () => {
    stage.replaceChildren(image)
    media?.addEventListener('change', play)
    play()
  }
  image.onerror = () => { report('unavailable') }
  image.src = url
  return () => {
    image.onload = image.onerror = null
    if (!stage.contains(image)) image.removeAttribute('src')
    media?.removeEventListener('change', play)
    stop()
  }
}
