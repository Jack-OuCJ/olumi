// @vitest-environment jsdom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { clampPrefs } from '../packages/contracts/src/prefs.ts'
import { controls } from '../packages/client/src/features/context-stats/context-stats.settings.ts'
import { closePaletteManager, openPaletteManager } from '../packages/client/src/features/settings/palette-manager.ts'

// The bundle entry requires the Web loader. Exercise the same hook from source.
vi.mock('@deepseek-ai/dsh-client-ui-primitives/client', () => import('../../../ui-primitives/src/client/useModalLayer.ts'))

// Supply the generated preview data without replacing the modal host or focus layer.
vi.mock('../packages/client/src/shared/motion.ts', () => ({ motionMs: () => 0 }))
vi.mock('../packages/client/src/shared/segment-group.ts', () => ({ ClaudeStyleSegmentGroup: 'div', useSlidingPill() {} }))
vi.mock('../packages/client/src/features/settings/settings-controls.ts', () => ({ createSettingsControls: () => ({ segment: () => null }) }))
vi.mock('../packages/client/src/shared/palette-colours.ts', async () => {
  const pair = { light: '#000000', dark: '#ffffff' }
  return {
    ...await import('../packages/client/src/shared/oklch.ts'),
    presetCard: () => ({ edges: 'surface' }),
    schemeColours: () => ({ accent: '#dd8833', background: pair, text: pair, code: pair, link: pair }),
  }
})

afterEach(async () => {
  cleanup()
  // A failing teardown assertion must not leave a keyboard layer in the next case.
  await act(async () => {
    for (const dialog of screen.queryAllByRole('dialog')) {
      fireEvent.keyDown(document, { key: 'Escape' })
      fireEvent.animationEnd(dialog)
    }
  })
})

it.each(['open', 'closing'])('releases the %s palette dialog when the settings owner loses its stylesheet', async state => {
  const page = render(createElement('button', null, 'Settings'))
  const anchor = within(page.container).getByRole('button')
  anchor.focus()
  await act(async () => { openPaletteManager({}) })
  const dialog = screen.getByRole('dialog')
  expect(dialog.contains(document.activeElement)).toBe(true)
  if (state === 'closing') {
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(dialog.isConnected).toBe(true)
  }
  // The settings cleanup runs without any subsequent animation events.
  await act(async () => { closePaletteManager() })
  expect(dialog.isConnected).toBe(false)
  expect(document.activeElement).toBe(anchor)
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true)
})

it('releases the billing editor without saving when its row unmounts', async () => {
  const write = vi.fn()
  const row = render(createElement(controls['billing-table'], { prefs: clampPrefs({}), write, disabled: false }))
  fireEvent.click(within(row.container).getByRole('button'))
  const dialog = screen.getByRole('dialog')
  expect(dialog.contains(document.activeElement)).toBe(true)
  await act(async () => { row.unmount() })
  expect(dialog.isConnected).toBe(false)
  expect(fireEvent.keyDown(document, { key: 'Escape' })).toBe(true)
  expect(write).not.toHaveBeenCalled()
})

it('waits for the panel exit on ordinary dismissal', async () => {
  await act(async () => { openPaletteManager({}) })
  const dialog = screen.getByRole('dialog')
  fireEvent.keyDown(document, { key: 'Escape' })
  await act(async () => { fireEvent.animationEnd(dialog.firstElementChild!) })
  expect(dialog.isConnected).toBe(true)
  await act(async () => { fireEvent.animationEnd(dialog) })
  expect(dialog.isConnected).toBe(false)
})
