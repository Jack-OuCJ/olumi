// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { playSheet } from '../src/client/mascot/player.ts'

afterEach(() => { vi.unstubAllGlobals() })

function setup() {
  const images: HTMLImageElement[] = []
  const cancel = vi.fn()
  const animate = vi.fn(() => ({ cancel }))
  vi.stubGlobal('Image', class {
    constructor() {
      const image = Object.assign(document.createElement('img'), { animate })
      images.push(image)
      return image
    }
  })
  const media = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', () => media)
  const stage = document.createElement('span')
  const status = vi.fn()
  return { images, animate, cancel, media, stage, status }
}

it('fetches only the requested action, stops on its still when motion changes, and ignores a late load', () => {
  const { stage, images, animate, cancel, media, status } = setup()
  const show = (url: string | undefined) => playSheet(stage, { character: 'knitgirl', action: 'thinking', motion: 'system', url }, status)
  const stop = show('/thinking.png')
  expect(images.map(i => i.getAttribute('src'))).toEqual(['/thinking.png'])
  expect(stage.children.length).toBe(0)
  images[0]!.dispatchEvent(new Event('load'))
  expect(animate).toHaveBeenCalledTimes(2)
  expect(animate).toHaveBeenLastCalledWith(expect.arrayContaining([expect.objectContaining({ offset: 0, easing: 'steps(1)' })]),
    expect.objectContaining({ delay: 500, iterations: Infinity }))
  media.matches = true
  media.dispatchEvent(new Event('change'))
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(images[0]!.style.transform).toBe('translate(0px, -264px)')
  stop()
  const abandon = show('/old.png')
  abandon()
  const close = show('/missing.png')
  images[2]!.dispatchEvent(new Event('error'))
  images[1]!.dispatchEvent(new Event('load'))
  expect(stage.firstChild).toBe(images[0])
  expect(status).toHaveBeenLastCalledWith('unavailable')
  close()
  media.matches = false
  media.dispatchEvent(new Event('change'))
  expect(animate).toHaveBeenCalledTimes(2)
  stage.replaceChildren()
  show(undefined)()
  expect(images).toHaveLength(3)
  expect(stage.children.length).toBe(0)
})
