// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { createMascotPlayer } from '../packages/client/src/features/mascot/mascot-player.ts'
import { characters } from '../packages/client/src/features/mascot/preview-characters.ts'

const motion = vi.hoisted(() => ({ reduced: true }))
vi.mock('../packages/client/src/core/prefs.ts', () => ({ motionReduced: () => motion.reduced }))
vi.mock('../packages/client/src/shared/motion.ts', () => ({ motionMs: () => 120, motionValue: () => '8px', motionEaseAt: () => 1 }))
vi.mock('../packages/engine/src/host.ts', () => ({
  COMPOSER_STACK: '[data-stack]', findHeroRoot: () => document.body, findComposerCard: () => document.body.firstElementChild,
}))
vi.mock('../packages/client/src/features/mascot/mascot-signals.ts', () => ({
  createMascotSignals: () => ({ follow() {}, dispose() {}, read: () => ({ state: 'idle', animation: 'idle', priority: 1 }) }),
}))
vi.mock('../packages/client/src/features/mascot/mascot-bubble.ts', () => ({
  createMascotBubble: () => ({ element: document.createElement('span'), enter() {}, leave() {}, dispose() {} }),
}))

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
  motion.reduced = true
})

function mount(name: 'claudegirl' | 'knitgirl') {
  vi.useFakeTimers()
  const card = document.body.appendChild(document.createElement('div'))
  const { sheets, frameMs } = characters[name]
  const player = createMascotPlayer({ get: vi.fn(), effect: vi.fn() }, { retire: vi.fn() }, {
    name, sheets, frameMs, extras: [],
    createSheets: () => ({ ready: () => true, failed: () => false, paint() {}, dispose() {} }),
  })
  player.sync(false)
  const root = card.querySelector<HTMLElement>('[data-ready]')!
  const hit = root.querySelector<HTMLElement>(`.dsh-claude-${name}-hit`)!
  const strip = root.querySelector<HTMLElement>(`.dsh-claude-${name}-strip`)!
  hit.setPointerCapture = vi.fn()
  const cancel = vi.fn()
  const animate = vi.fn(() => ({ finished: new Promise(() => {}), cancel }))
  Object.defineProperty(strip, 'animate', { value: animate })
  const pointer = (type: string, clientX = 0) => hit.dispatchEvent(new MouseEvent(type, { clientX }))
  return { root, strip, animate, cancel, pointer, player }
}

it.each(['claudegirl', 'knitgirl'] as const)('uses still feedback for %s taps without starting motion', name => {
  const { root, strip, pointer, animate, player } = mount(name)
  try {
    const idle = strip.style.transform
    pointer('pointerdown')
    pointer('pointerup')
    expect(root.dataset.animation).toBe('poke-right')
    expect(animate).not.toHaveBeenCalled()
    expect(strip.style.transform).not.toBe(idle)
    vi.advanceTimersByTime(4000)
    expect(root.dataset.animation).toBe('idle')
  } finally { player.dispose() }
})

it.each(['claudegirl', 'knitgirl'] as const)('holds the static drag pose for %s until release', name => {
  const { root, strip, pointer, animate, player } = mount(name)
  try {
    const idle = strip.style.transform
    pointer('pointerdown')
    pointer('pointermove', 20)
    vi.advanceTimersByTime(3000)
    expect(root.dataset.animation).toBe('drag')
    expect(strip.style.transform).not.toBe(idle)
    expect(root.style.transform).toBe('')
    pointer('pointerup', 20)
    expect(root.dataset.animation).toBe('idle')
    expect(animate).not.toHaveBeenCalled()
  } finally { player.dispose() }
})

it('stops a playing drag when motion is reduced mid-press', () => {
  const { root, strip, pointer, animate, cancel, player } = mount('knitgirl')
  try {
    pointer('pointerdown')
    pointer('pointermove', 20)
    const held = strip.style.transform
    motion.reduced = false
    player.sync(false)
    expect(animate).toHaveBeenCalledTimes(1)
    motion.reduced = true
    player.sync(false)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(strip.style.transform).toBe(held)
    pointer('pointercancel')
    expect(root.dataset.animation).toBe('idle')
    expect(animate).toHaveBeenCalledTimes(1)
  } finally { player.dispose() }
})

it('cancels the current interaction when reduced motion is enabled and resumes playback when disabled', () => {
  const { root, strip, pointer, animate, cancel, player } = mount('claudegirl')
  try {
    motion.reduced = false
    pointer('pointerdown')
    pointer('pointerup')
    expect(animate).toHaveBeenCalledTimes(1)
    motion.reduced = true
    player.sync(false)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(strip.style.transform).not.toBe('')
    vi.advanceTimersByTime(4000)
    expect(root.dataset.animation).toBe('idle')
    expect(animate).toHaveBeenCalledTimes(1)
    motion.reduced = false
    player.sync(false)
    expect(animate).toHaveBeenCalledTimes(2)
  } finally { player.dispose() }
})
