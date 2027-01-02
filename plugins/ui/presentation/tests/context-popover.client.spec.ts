// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ContextContent } from '../packages/client/src/features/context-stats/context-popover.ts'
import type { PanelContextDetail, SessionPanelValue } from '../packages/contracts/src/session-panel.ts'

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
const container = document.createElement('div')
document.body.append(container)
let root: ReturnType<typeof createRoot>

afterEach(() => { act(() => root.unmount()); vi.unstubAllGlobals() })

function render(count: number) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const entries: PanelContextDetail[] = Array.from({ length: count }, (_, i) => ({ name: `item-${i}`, kind: 'mcp', tokens: 1 }))
  const value: SessionPanelValue = {
    outputs: [], directory: null,
    policy: { percent: null, maxPercent: 75, status: 'idle', error: null },
    context: {
      used: 380, window: 1000, estimated: true,
      parts: [{ kind: 'conversation', tokens: 200 }, { kind: 'tool-call', tokens: 50 }, { kind: 'tool-result', tokens: 130 }],
      details: { mcp: entries, memory: entries, skills: entries, deferred: entries },
    },
  }
  root = createRoot(container)
  act(() => root.render(createElement(ContextContent, { id: 'sample', reading: { value, failed: false }, lifetime: new AbortController().signal })))
}

it.each([0, 12, 13, 64])('uses the full window and isolates only lists over twelve items (%i)', (count) => {
  render(count)
  expect(container.textContent).toContain('38% used')
  expect(container.textContent).toContain('62% left')
  expect(container.textContent).toContain('Tool calls and results18%')
  expect(container.textContent).toContain('ReasoningUnavailable')
  expect(Array.from(container.querySelectorAll('i'), i => i.style.width)).toEqual(['20%', '18%'])
  expect(container.querySelectorAll('details:not([open])')).toHaveLength(4)
  expect(container.querySelectorAll('ul[tabindex="0"]')).toHaveLength(count > 12 ? 4 : 0)
  for (const group of container.querySelectorAll('details')) {
    expect(group.querySelectorAll('li')).toHaveLength(count)
    if (count) expect(group.textContent).toContain(`item-${count - 1}`)
  }
  expect(container.querySelector('details:last-child li')?.textContent ?? '').not.toContain('%')
})

it('does not send unsupported values and submits a custom threshold only on apply', async () => {
  render(0)
  const fetch = vi.fn(async () => Response.json({ ok: true, policy: { percent: 55, error: null } }))
  vi.stubGlobal('fetch', fetch)
  const select = container.querySelector('select')!
  expect(select.value).toBe('auto')
  expect(select.querySelector<HTMLOptionElement>('option[value="80"]')?.disabled).toBe(true)
  act(() => { select.value = 'custom'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  const input = container.querySelector('input')!
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  for (const n of ['', '19', '96', '70.5', '90', '55']) {
    act(() => { set.call(input, n); input.dispatchEvent(new Event('input', { bubbles: true })) })
    expect(fetch).not.toHaveBeenCalled()
    await act(async () => { container.querySelector('form')!.requestSubmit() })
  }
  expect(fetch).toHaveBeenCalledExactlyOnceWith('/olumi-ui/session-threshold?id=sample', expect.objectContaining({ method: 'POST', body: '{"percent":55}' }))
})
