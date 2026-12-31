import { mascotUrl } from '../../../../../../src/client/mascot/assets.ts'
import type { MascotName } from './mascot-player'

/** Decode only the requested package asset. Missing public-build entries never start a request. */
export function createRoutedSheets(name: MascotName, onReady: (key: string) => void, onFailure?: () => void) {
  // A cached URL does not guarantee a decoded bitmap on a later visit. Keep
  // the actual image through handoff and reuse it for successive taps.
  const sheets = new Map<string, 'loading' | 'ready' | 'failed' | HTMLImageElement>()
  /** False once disposed: a load landing after the character left is dropped. */
  let alive = true

  /**
   * Whether a sheet is ready to paint, starting its load the first time.
   * @param key - the animation.
   */
  function ready(key: string) {
    const known = sheets.get(key)
    if (known !== undefined) return known === 'ready' || known instanceof HTMLImageElement
    const address = mascotUrl(name, key)
    if (!address) return false
    sheets.set(key, 'loading')
    const image = new Image()
    image.alt = ''
    image.draggable = false
    if (name === 'knitgirl') image.decoding = 'sync'
    image.src = address
    const settle = (ok: boolean) => {
      if (sheets.get(key) !== 'loading') return
      sheets.set(key, !ok ? 'failed' : name === 'knitgirl' ? image : 'ready')
      if (alive) {
        if (ok) onReady(key)
        else onFailure?.()
      }
    }
    image.decode().then(() => settle(true), () => settle(false))
    return false
  }

  function failed(key: string) {
    return !mascotUrl(name, key) || sheets.get(key) === 'failed'
  }

  function forgetFailure(key: string) {
    if (failed(key)) sheets.delete(key)
  }

  function showDecoded(strip: HTMLElement, key: string) {
    const image = sheets.get(key)
    if (!(image instanceof HTMLImageElement)) throw new Error(`olumi-ui: missing decoded ${name} sheet for "${key}"`)
    if (strip.firstElementChild !== image) strip.replaceChildren(image)
    // Both cheeks must be ready at contact: a complete tap burst can arrive
    // in one task. The strip owns the active atlas; release unused preloads.
    for (const [candidate, value] of sheets) {
      if (!(value instanceof HTMLImageElement) || candidate === 'poke-left' || candidate === 'poke-right') continue
      if (candidate !== key && (candidate.startsWith('drag') || candidate === 'tickle') && key !== 'idle') continue
      sheets.delete(candidate)
    }
  }

  function dispose() {
    alive = false
    sheets.clear()
  }

  return { ready, failed, forgetFailure, showDecoded, dispose }
}

export function createRoutedSheetAdapter(name: MascotName) {
  return (onReady: () => void, onFailure?: () => void) => {
    const sheets = createRoutedSheets(name, onReady, onFailure)
    return {
      ready: sheets.ready,
      failed: sheets.failed,
      forgetFailure: sheets.forgetFailure,
      paint(style: CSSStyleDeclaration, key: string, strip: HTMLElement) {
        if (name === 'knitgirl') return sheets.showDecoded(strip, key)
        const url = mascotUrl(name, key)
        if (url) style.setProperty('--dsh-claude-mascot-sheet', `url("${url}")`)
      },
      dispose: sheets.dispose,
    }
  }
}
