// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import manifest from '../packages/client/src/features/model/model-picker.manifest.ts'
import { createSeatLabels, type SeatLabelOptions } from '../packages/client/src/features/model/seat-labels.ts'
import { reloadRecentModels, removeRecentModel, restoreRecentModel } from '../packages/client/src/features/model/recent-models.ts'

vi.mock('../packages/client/src/constants.ts', () => ({ ANY_COMPOSER_REQUIRES: [], SLOT_NODE_ATTR: 'data-test-owned' }))
vi.mock('../packages/client/src/shared/model-copy.ts', () => ({ loadModelCopy() {} }))
vi.mock('../packages/client/src/shared/swapping-text.ts', () => ({ releaseSwappingText() {}, setSwappingText() {} }))
vi.mock('../packages/client/src/core/prefs.ts', () => ({ readPrefs: () => ({ effortSlider: false }) }))
vi.mock('../packages/client/src/features/model/copy.ts', () => ({ copy: () => 'Model' }))
vi.mock('../packages/engine/src/host.ts', () => ({
  findPrimaryModelSlot: () => document.querySelector('[data-slot="conversation.input.model"]'),
}))

it('installs the model and description controls with only the composer available', () => {
  expect(manifest.reads).toEqual(['composer'])
  expect(manifest.settingsRows.map(row => row.pref)).toContain('modelDescriptions')
})

it('keeps a single model menu target when the host supplies the effort control', () => {
  const slot = document.createElement('div')
  slot.dataset.slot = 'conversation.input.model'
  slot.innerHTML = '<div><button aria-haspopup="menu">Model · High</button></div>'
  document.body.append(slot)
  const modelCatalog: Partial<SeatLabelOptions['modelCatalog']> = {
    directory: () => null, warm() {}, snapshot: () => null, current: () => null, reset() {},
  }
  const options: SeatLabelOptions = {
    ctx: { get: vi.fn(), effect: vi.fn() }, mount: {}, slots: () => null,
    ui: { retire() {}, composer: { isActive: () => true } as NonNullable<SeatLabelOptions['ui']['composer']> },
    cards: { ensureChrome: () => false, dropNodes() {} } as SeatLabelOptions['cards'],
    modelCatalog: modelCatalog as SeatLabelOptions['modelCatalog'],
  }
  const seat = createSeatLabels(options)
  const external = document.createElement('div')
  document.body.append(external)
  const independent = createSeatLabels({ ...options, mount: { slot: external } })
  try {
    independent.sync()
    seat.sync()
    seat.sync()
    expect(slot.querySelectorAll('button[aria-haspopup="menu"]')).toHaveLength(1)
    expect(slot.querySelector('[data-dsh-claude-model-host]')).toBeNull()
    expect(independent.trigger()).not.toBeNull()
    slot.replaceChildren()
    seat.sync()
    expect(seat.trigger()).not.toBeNull()
  } finally {
    seat.drop()
    independent.drop()
    external.remove()
    slot.remove()
  }
})

it('reads legacy recents without writing back when removing or restoring a model', () => {
  const model = { provider: 'direct', model: 'flash' }
  const legacy = JSON.stringify([model])
  localStorage.setItem('dsh-claude-style:recent-models', legacy)
  try {
    expect(reloadRecentModels()).toEqual([model])
    expect(removeRecentModel(model)).toBe(0)
    expect(reloadRecentModels()).toEqual([])
    expect(localStorage.getItem('dsh-claude-style:recent-models')).toBe(legacy)
    expect(localStorage.getItem('dsh-claude-style:removed-recent-models')).toBeNull()
    restoreRecentModel(model)
    expect(localStorage.getItem('olumi-ui:recent-models')).toBe(legacy)
    expect(reloadRecentModels()).toEqual([model])
  } finally {
    localStorage.clear()
  }
})
