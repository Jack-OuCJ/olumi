// @vitest-environment jsdom
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { makeTranslate, sessionSnapshot, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_PREFERENCES, type Preferences } from '../src/preferences.ts'
import { registerMascot } from '../src/client/mascot/native-character.ts'
import { MascotPreview } from '../src/client/mascot/MascotPreview.tsx'
import { mascotLocales } from '../src/client/mascot/locales.ts'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function sheets() {
  const images: HTMLImageElement[] = []
  const cancel = vi.fn()
  vi.stubGlobal('Image', class {
    constructor() {
      const image = Object.assign(document.createElement('img'), { animate: vi.fn(() => ({ cancel })) })
      images.push(image)
      return image
    }
  })
  vi.stubGlobal('__OLUMI_MASCOT_URLS__', Object.fromEntries(['knitgirl', 'claudegirl'].flatMap(character =>
    ['idle', 'typing', 'drag-lift', 'drag', 'drag-land', 'idle-tea', 'tickle'].map(action => [
      `${character}/${action}`, `/${character}/${action}.png`,
    ]))))
  function load() {
    const image = images.at(-1)!
    act(() => { image.dispatchEvent(new Event('load')) })
    return image.getAttribute('src')
  }
  return { images, load, cancel }
}

it('opens a local action preview only on demand and discards its character when closed', () => {
  const { images, load, cancel } = sheets()
  const t = makeTranslate(mascotLocales.en, { claudegirl: 'Young lady', knitgirl: 'Warm tea girl' })
  render(<MascotPreview mascot="knitgirl" motion="system" t={t} />)
  expect(images).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Preview actions' }))
  expect(load()).toBe('/knitgirl/idle.png')
  fireEvent.click(screen.getByRole('button', { name: 'Preview character: Warm tea girl' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Young lady' }))
  expect(load()).toBe('/claudegirl/idle.png')
  fireEvent.click(screen.getByRole('button', { name: 'Action: Idle' }))
  expect(screen.getAllByRole('menuitem')).toHaveLength(26)
  fireEvent.click(screen.getByRole('menuitem', { name: 'Drink tea' }))
  expect(load()).toBe('/claudegirl/idle-tea.png')
  fireEvent.click(screen.getByRole('button', { name: 'Close preview' }))
  expect(cancel).toHaveBeenCalledTimes(3)
  fireEvent.click(screen.getByRole('button', { name: 'Preview actions' }))
  expect(load()).toBe('/knitgirl/idle.png')
})

async function composer() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('en')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const id = 'primary' as SessionId
  await runtime.sessions.add({ id, snapshot: { blank: true } })
  const session = runtime.sessions.retain(id, { source: 'mainView' })
  onTestFinished(() => session.release())
  await runtime.declare({ 'conversation.input.dock': { kind: 'list', scope: 'session' } })
  const listeners = new Set<() => void>()
  let prefs = DEFAULT_PREFERENCES
  const feature = await runtime.mount(ctx => registerMascot(ctx, {
    getSnapshot: () => prefs,
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }))
  const zone = {
    session: sessionSnapshot(id),
    input: { draft: '', phase: 'plain' as const, draftRev: 0, occurrences: [], attachmentIds: [], queue: [] },
  }
  const view = runtime.renderSlot('conversation.input.dock', zone, { session })
  function update(patch: Partial<Preferences>) {
    prefs = { ...prefs, ...patch }
    act(() => { for (const notify of listeners) notify() })
  }
  return { update, view, zone, feature, listeners }
}

it('keeps the real dock inert without assets and disposes its preference subscription', async () => {
  const { feature, listeners } = await composer()
  expect(screen.queryByRole('button')).toBeNull()
  await feature.dispose()
  expect(listeners.size).toBe(0)
})

it('releases failed gestures so subsequent draft activity and gestures can load', async () => {
  const { load, images } = sheets()
  const { view, zone } = await composer()
  expect(load()).toBe('/knitgirl/idle.png')
  fireEvent.click(screen.getByRole('button'))
  expect(images.at(-1)!.getAttribute('src')).toBe('/knitgirl/tickle.png')
  act(() => { images.at(-1)!.dispatchEvent(new Event('error')) })
  expect(screen.getByRole('button').querySelector('img')).toBe(images[0])
  view.update({ ...zone, input: { ...zone.input, draft: 'hello', draftRev: 1 } })
  expect(load()).toBe('/knitgirl/typing.png')
  fireEvent.click(screen.getByRole('button'))
  expect(load()).toBe('/knitgirl/tickle.png')
})

it('reacts to the draft, drag and release, then drops late sheets on disable', async () => {
  const { load, images, cancel } = sheets()
  const { update, view, zone, feature } = await composer()
  expect(load()).toBe('/knitgirl/idle.png')
  view.update({ ...zone, input: { ...zone.input, draft: 'hello', draftRev: 1 } })
  expect(load()).toBe('/knitgirl/typing.png')
  const button = screen.getByRole('button')
  const capture = vi.fn()
  Object.assign(button, { setPointerCapture: capture })
  vi.useFakeTimers()
  fireEvent.pointerDown(button, { pointerId: 3, button: 0, clientX: 5, clientY: 5 })
  expect(capture).toHaveBeenCalledWith(3)
  fireEvent.pointerMove(button, { pointerId: 3, clientX: 90, clientY: 6 })
  expect(load()).toBe('/knitgirl/drag-lift.png')
  act(() => { vi.advanceTimersByTime(400) })
  expect(load()).toBe('/knitgirl/drag.png')
  fireEvent.pointerUp(button, { pointerId: 3 })
  expect(load()).toBe('/knitgirl/drag-land.png')
  act(() => { vi.advanceTimersByTime(620) })
  expect(load()).toBe('/knitgirl/typing.png')
  update({ mascot: 'claudegirl', motion: 'off' })
  expect(load()).toBe('/claudegirl/typing.png')
  expect(images.at(-1)!.animate).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button'))
  expect(images.at(-1)!.getAttribute('src')).toBe('/claudegirl/tickle.png')
  update({ mascot: 'off' })
  act(() => { images.at(-1)!.dispatchEvent(new Event('load')) })
  expect(screen.queryByRole('button')).toBeNull()
  expect(vi.getTimerCount()).toBe(0)
  expect(cancel).toHaveBeenCalled()
  vi.useRealTimers()
  await feature.dispose()
})
