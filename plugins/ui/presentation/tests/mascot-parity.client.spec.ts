import { afterEach, expect, it, vi } from 'vitest'
import copy from '../packages/client/src/features/mascot/mascot.copy.json'
import manifest from '../packages/client/src/features/mascot/mascot.manifest.ts'
import { characters, previewStrip } from '../packages/client/src/features/mascot/preview-characters.ts'
import { createRoutedSheets } from '../packages/client/src/features/mascot/routed-sheets.ts'
import { decideStage, finishStage, freshStage } from '../packages/client/src/features/mascot/mascot-stage.ts'
import { actions } from '../../src/client/mascot/timing.ts'

afterEach(() => { vi.unstubAllGlobals() })

it('offers only the two approved character sets and their 26 action labels', () => {
  expect(manifest.prefValues).toEqual(['claudegirl', 'knitgirl'])
  expect(Object.keys(characters)).toEqual(['claudegirl', 'knitgirl'])
  const keys = Object.keys(copy)
  expect(keys.filter(key => !/^(mascot|action-|knitgirl-|claudegirl-)/.test(key)).length).toBe(0)
  expect(keys.filter(key => /^action-/.test(key)).sort()).toEqual(actions.map(key => `action-${key}`).sort())
  expect(actions).toHaveLength(26)
})

it('leaves the public build free of image requests for either character', () => {
  vi.stubGlobal('__OLUMI_MASCOT_URLS__', {})
  const image = vi.fn()
  vi.stubGlobal('Image', image)
  for (const id of ['claudegirl', 'knitgirl'] as const) {
    const sheets = createRoutedSheets(id, vi.fn())
    for (const action of actions) {
      expect(previewStrip(id, action, 3).body).toBeUndefined()
      expect(sheets.ready(action)).toBe(false)
      expect(sheets.failed(action)).toBe(true)
    }
    sheets.dispose()
  }
  expect(image).not.toHaveBeenCalled()
})

it('decodes on demand at the same document-relative URL as the preview and drops late arrivals', async () => {
  const url = 'assets/knitgirl-poke-left.png'
  vi.stubGlobal('__OLUMI_MASCOT_URLS__', { 'knitgirl/poke-left': url })
  const requested: string[] = []
  class ImageStub {
    src = ''
    async decode() { requested.push(this.src) }
  }
  vi.stubGlobal('Image', ImageStub)
  vi.stubGlobal('HTMLImageElement', ImageStub)
  const ready = vi.fn()
  const sheets = createRoutedSheets('knitgirl', ready)
  const spec = previewStrip('knitgirl', 'poke-left', 3)
  expect(spec.body).toBe(url)
  expect(spec.sheet.still).toBe(40)
  expect(spec.height).toBe(8 * 66 * 3)
  expect(requested).toEqual([])
  expect(sheets.ready('poke-left')).toBe(false)
  expect(sheets.ready('poke-left')).toBe(false)
  expect(requested).toEqual([url])
  sheets.dispose()
  await Promise.resolve()
  expect(ready).not.toHaveBeenCalled()
})

it('keeps a drag ahead of work and skips idle extras under reduced motion', () => {
  const state = freshStage(0)
  const reduced = { extras: ['idle-tea'], extrasAllowed: false, random: () => 0, doze: 'idle-yawn' }
  state.press = { id: 1, x: 0, y: 0, lifted: true }
  state.reaction = { key: 'drag-lift', mode: 'once', fresh: false }
  finishStage(state, 'drag-lift', 500, reduced.random)
  expect(decideStage(state, 500, { state: 'working', animation: 'typing', priority: 3 }, reduced).key).toBe('drag')
  const idle = freshStage(0)
  expect(decideStage(idle, 60000, { state: 'idle', animation: 'idle', priority: 1 }, reduced).key).toBe('sleeping')
})
