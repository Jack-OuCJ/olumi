import { expect, it } from 'vitest'
import { actions, timeline } from '../src/client/mascot/timing.ts'

it('plays the two authored sets without stretching short frames or exposing padded cells', () => {
  expect(new Set(actions).size).toBe(26)
  for (const character of ['claudegirl', 'knitgirl'] as const) {
    for (const action of actions) {
      const { still, count, columns, phases } = timeline(character, action)
      expect(still).toBeLessThan(count)
      expect(columns).toBe(character === 'knitgirl' ? 12 : count)
      for (const phase of phases) {
        expect(phase.duration).toBeGreaterThan(0)
        expect(phase.frames.at(-1)!.index).toBeLessThan(count)
        expect(phase.frames[0]!.offset).toBe(0)
        expect(phase.frames.at(-1)!.offset).toBeLessThan(1)
        if (character === 'knitgirl') expect(phase.duration).toBeCloseTo(phase.frames.length * 1000 / 60)
      }
    }
  }
  const [blink] = timeline('claudegirl', 'idle').phases
  expect(blink!.duration).toBe(2330)
  expect(blink!.frames[2]!.offset).toBeCloseTo(480 / 2330)
  const thinking = timeline('knitgirl', 'thinking')
  expect(thinking.still).toBe(48)
  expect(thinking.phases.map(p => [p.frames[0]!.index, p.frames.at(-1)!.index])).toEqual([[0, 29], [30, 129]])
  expect(thinking.phases[0]!.duration).toBe(500)
  expect(timeline('knitgirl', 'idle-monocle').phases[0]!.frames.at(-1)!.index).toBe(229)
})
