// @vitest-environment jsdom

import { act, fireEvent, screen, within } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { ModelCatalog } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { ModelSelection, SessionSelectModelRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import type { SubagentSelectModelRequest } from '@deepseek-ai/dsh-subagent/client'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import * as models from '../src/client/index.ts'
import { dictionaries } from '../src/client/locales.ts'

async function renderSpeedPicker(options: {
  child?: 'continuable' | 'one-shot' | 'unknown'
  locked?: boolean
  failedLoads?: number
  beforeCatalog?: () => Promise<void>
  beforeSelect?: () => Promise<{ ok: false; error: { code: string; message: string } } | undefined>
} = {}) {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  locale.setLocale('en')
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('commandUi', { register: () => () => {} } as never)
  const route = { provider: 'openai-codex', model: 'gpt-6.2-sol' }
  const reasoning = { defaultEffort: 'high', efforts: [
    { id: 'low', name: 'Low' }, { id: 'medium', name: 'Medium' }, { id: 'high', name: 'High' },
  ] }
  let catalog: ModelCatalog = {
    default: route,
    routableProviders: [route.provider, 'other'],
    groups: [{
      id: route.provider,
      name: 'OpenAI Codex',
      models: [
        { id: route.model, name: 'GPT-6.2 Sol', speeds: ['standard', 'fast', 'ultrafast'], reasoning },
        { id: 'fast-only', name: 'Fast-only model', speeds: ['standard', 'fast'] },
        { id: 'no-speed', name: 'No-speed model' },
      ],
    }, {
      id: 'other', name: 'Other channel', models: [{
        id: route.model, name: 'GPT-6.2 Sol', speeds: ['standard', 'fast'],
        reasoning: { efforts: reasoning.efforts.slice(0, 2), defaultEffort: 'low' },
      }],
    }],
    failures: [],
  }
  let selectionSpeed: ModelSelection['speed'] = options.child === undefined ? undefined : 'fast'
  const writes: SessionSelectModelRequest[] = []
  const writeSelection = async ({ sessionId, provider, model, speed, reasoningEffort, switchSpeed }: SessionSelectModelRequest) => {
    const rejected = await options.beforeSelect?.()
    if (rejected !== undefined) return rejected
    const selected = { provider, model, ...reasoningEffort === undefined ? {} : { reasoningEffort } }
    selectionSpeed = speed ?? switchSpeed ?? selectionSpeed
    const projection = { lastUsed: null, next: selected, ...selectionSpeed === undefined ? {} : { speed: selectionSpeed } }
    await runtime.sessions.setProjection(sessionId, 'modelSelection', projection)
    return { ok: true, value: { selected: { ...selected, ...speed === undefined ? {} : { speed } } } }
  }
  let selectionWrite: ReturnType<typeof writeSelection> | undefined
  const childSelections: SubagentSelectModelRequest[] = []
  const selectModel = (request: SessionSelectModelRequest) => {
    writes.push(request)
    selectionWrite = writeSelection(request)
    return selectionWrite
  }
  let catalogRequests = 0
  runtime.remote.provideNamespaces({
    models: { catalog: async () => {
      catalogRequests++
      if (options.beforeCatalog) await options.beforeCatalog()
      if (catalogRequests > (options.failedLoads ?? 0)) return { ok: true, value: catalog }
      return { ok: false, error: { code: 'gateway/internal', message: 'catalog offline' } }
    } },
    session: { selectModel },
    subagents: {
      selectModelByUser: (request: SubagentSelectModelRequest) => {
        childSelections.push(request)
        const { childSessionId: sessionId, ...selection } = request
        return selectModel({ sessionId, ...selection })
      },
    },
  })
  await runtime.declare({
    'conversation.input.model': { kind: 'single', scope: 'session' },
    'conversation.input.left': { kind: 'list', scope: 'session' },
    'conversation.input.right': { kind: 'list', scope: 'session' },
  })
  const id = await runtime.sessions.add({ id: 'codex-speed' })
  await runtime.sessions.setProjection(id, 'modelSelection', {
    lastUsed: null, next: route, ...selectionSpeed === undefined ? {} : { speed: selectionSpeed },
  })
  const session = runtime.sessions.retain(options.child !== undefined
    ? { parentSessionId: await runtime.sessions.add({ id: 'parent' }), childSessionId: id, mode: options.child }
    : id)
  await session.ready
  await runtime.mount({ inject, apply })
  const plugin = await runtime.mount(models)
  const left = runtime.renderSlot('conversation.input.left', {}, { session }).view
  const right = runtime.renderSlot('conversation.input.right', {}, { session }).view
  const seat = runtime.renderSlot('conversation.input.model', { locked: options.locked ?? false }, { session })
  async function clickSelection(row: HTMLElement): Promise<void> {
    fireEvent.click(row)
    await selectionWrite
    await runtime.flush()
  }
  return { left, right, clickSelection, childSelections, writes, runtime, plugin, locale, seat,
    requests: () => catalogRequests,
    withdrawHigh: async (defaultEffort: string | undefined) => {
      catalog = { ...catalog, groups: catalog.groups.map(group => ({
        ...group, models: group.models.map(model => model.reasoning === reasoning
          ? { ...model, reasoning: { efforts: reasoning.efforts.slice(0, 2), ...defaultEffort === undefined ? {} : { defaultEffort } } }
          : model),
      })) }
      runtime.remote.emit('llm/models-updated', [route.provider])
      await runtime.flush()
    },
    settle: async () => { await selectionWrite; await runtime.flush() } }
}

async function renderSelectablePicker(options?: Parameters<typeof renderSpeedPicker>[0]) {
  const view = await renderSpeedPicker(options)
  const trigger = await screen.findByRole('button', { name: /Select model, current GPT-6.2 Sol/ })
  return { ...view, trigger }
}

it('keeps a single model dialog across provider search, independent pins, and selection', async () => {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: () => {} })
  onTestFinished(() => {
    if (original) Object.defineProperty(Element.prototype, 'scrollIntoView', original)
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
    localStorage.clear()
  })
  const { trigger, writes, clickSelection, plugin, runtime } = await renderSelectablePicker()
  const open = (button: HTMLElement) => {
    fireEvent.click(button)
    const panel = screen.getByRole('dialog', { name: 'Model and reasoning effort' })
    fireEvent.click(within(panel).getByRole('button', { name: 'Select model: GPT-6.2 Sol' }))
    return panel
  }
  const panel = open(trigger)
  const results = within(panel)
  fireEvent.click(results.getByRole('button', { name: 'Pin GPT-6.2 Sol, OpenAI Codex' }))
  fireEvent.click(results.getByRole('button', { name: 'Pin GPT-6.2 Sol, Other channel' }))
  expect(results.getAllByRole('button', { name: /^Unpin/ })[0]).toBe(document.activeElement)
  expect(document.activeElement?.getAttribute('aria-label')).toContain('Other channel')
  fireEvent.click(results.getByRole('button', { name: 'Unpin GPT-6.2 Sol, OpenAI Codex' }))
  expect(writes).toEqual([])
  await plugin.dispose()
  await runtime.mount(models)
  const again = open(await screen.findByRole('button', { name: /Select model, current GPT-6.2 Sol/ }))
  expect(within(again).getByRole('button', { name: 'Unpin GPT-6.2 Sol, Other channel' })).toBeDefined()
  fireEvent.change(within(again).getByRole('searchbox'), { target: { value: 'Other' } })
  expect(within(again).queryByRole('button', { name: /OpenAI Codex/ })).toBeNull()
  await clickSelection(within(again).getByRole('button', { name: 'GPT-6.2 Sol, Other channel' }))
  expect(writes).toMatchObject([{ provider: 'other', model: 'gpt-6.2-sol', reasoningEffort: 'medium' }])
  expect(screen.getByRole('dialog')).toBe(again)
  expect(within(again).getByText('Medium')).toBeDefined()
})

it('explicitly carries Standard even when the Session has no saved speed', async () => {
  const { trigger, writes, clickSelection } = await renderSelectablePicker()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: /^Select model:/ }))
  await clickSelection(screen.getByRole('button', { name: 'GPT-6.2 Sol, Other channel' }))
  expect(writes).toMatchObject([{ provider: 'other', switchSpeed: 'standard', reasoningEffort: 'medium' }])
})

it.each(['medium', undefined])('repairs a withdrawn effort on the same route with catalog default %s', async (defaultEffort) => {
  const { trigger, writes, clickSelection, settle, withdrawHigh } = await renderSelectablePicker()
  fireEvent.click(trigger)
  const slider = screen.getByRole('slider')
  fireEvent.keyDown(slider, { key: 'Home' })
  await settle()
  fireEvent.keyDown(slider, { key: 'End' })
  await settle()
  expect(writes.at(-1)?.reasoningEffort).toBe('high')
  await withdrawHigh(defaultEffort)
  expect(screen.getByRole('alert').textContent).toContain('reasoning effort')
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('Medium')
  fireEvent.click(screen.getByRole('button', { name: /^Current: Standard/ }))
  expect(writes).toHaveLength(2)
  fireEvent.click(screen.getByRole('button', { name: /^Select model:/ }))
  await clickSelection(screen.getByRole('button', { name: 'GPT-6.2 Sol, OpenAI Codex' }))
  expect(writes.slice(2)).toEqual([{
    sessionId: 'codex-speed', provider: 'openai-codex', model: 'gpt-6.2-sol', reasoningEffort: 'medium',
  }])
  expect(screen.queryByRole('alert')).toBeNull()
  expect(trigger.textContent).toContain('Medium')
})

it('keeps the withdrawn effort warning on the trigger through dismissal and a refused repair', async () => {
  const refusal = { ok: false, error: { code: 'gateway/internal', message: 'repair refused' } } as const
  const pending = Promise.withResolvers<typeof refusal>()
  let rejectRepair = false
  const { trigger, writes, clickSelection, settle, withdrawHigh, locale, runtime } = await renderSelectablePicker({
    beforeSelect: () => rejectRepair ? pending.promise : Promise.resolve(undefined),
  })
  fireEvent.click(trigger)
  const slider = screen.getByRole('slider')
  fireEvent.keyDown(slider, { key: 'Home' })
  await settle()
  fireEvent.keyDown(slider, { key: 'End' })
  await settle()
  await withdrawHigh('medium')
  const expectUnconfirmed = () => {
    expect(trigger.textContent).toContain('Reselect')
    expect(trigger.textContent).not.toContain('Medium')
    expect(trigger.getAttribute('aria-label')).toContain('The saved reasoning effort is no longer available')
    expect(trigger.getAttribute('aria-label')).not.toContain('Medium')
  }
  expectUnconfirmed()
  fireEvent.keyDown(screen.getByRole('slider'), { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expectUnconfirmed()
  locale.setLocale('zh')
  await runtime.flush()
  expect(trigger.textContent).toContain('需重选')
  expect(trigger.getAttribute('aria-label')).toContain('模型已不再支持原推理等级')
  locale.setLocale('en')
  await runtime.flush()
  fireEvent.click(trigger)
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('Medium')
  expect(writes).toHaveLength(2)
  rejectRepair = true
  fireEvent.click(screen.getByRole('button', { name: /^Select model:/ }))
  const row = screen.getByRole('button', { name: 'GPT-6.2 Sol, OpenAI Codex' })
  fireEvent.click(row)
  expectUnconfirmed()
  pending.resolve(refusal)
  await settle()
  expect(screen.getByText(/repair refused/)).toBeDefined()
  expectUnconfirmed()
  fireEvent.pointerDown(document.body)
  expectUnconfirmed()
  fireEvent.click(trigger)
  expectUnconfirmed()
  expect(writes).toHaveLength(3)
  rejectRepair = false
  fireEvent.click(screen.getByRole('button', { name: /^Select model:/ }))
  await clickSelection(screen.getByRole('button', { name: 'GPT-6.2 Sol, OpenAI Codex' }))
  expect(trigger.textContent).toContain('Medium')
  expect(trigger.textContent).not.toContain('Reselect')
  expect(trigger.getAttribute('aria-label')).toContain('reasoning effort Medium')
})

it('keeps loading feedback for a cold catalog and restores the saved effort on rejection', async () => {
  const initial = Promise.withResolvers<void>()
  const refusal = { ok: false, error: { code: 'gateway/internal', message: 'effort refused' } } as const
  const save = Promise.withResolvers<typeof refusal>()
  const { settle } = await renderSpeedPicker({ beforeCatalog: () => initial.promise, beforeSelect: () => save.promise })
  const trigger = screen.getByRole('button', { name: /Select model/ })
  fireEvent.click(trigger)
  expect(screen.getByText('Refreshing model list…')).toBeDefined()
  initial.resolve()
  await screen.findByRole('button', { name: 'GPT-6.2 Sol, OpenAI Codex' })
  fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
  const slider = screen.getByRole('slider')
  fireEvent.keyDown(slider, { key: 'Home' })
  expect(trigger.textContent).toContain('Low')
  save.resolve(refusal)
  await settle()
  expect(trigger.textContent).toContain('High')
  expect(slider.getAttribute('aria-valuetext')).toBe('High')
  expect(screen.getByRole('alert').textContent).toContain('effort refused')
})

it('shows the chosen tier immediately and keeps it through a background settings refresh', async () => {
  const save = Promise.withResolvers<undefined>()
  const refresh = Promise.withResolvers<void>()
  let refreshing = false
  const { trigger, runtime, settle } = await renderSelectablePicker({
    beforeSelect: () => save.promise,
    beforeCatalog: () => refreshing ? refresh.promise : Promise.resolve(),
  })
  fireEvent.click(trigger)
  const panel = screen.getByRole('dialog')
  const slider = screen.getByRole('slider')
  fireEvent.keyDown(slider, { key: 'Home' })
  expect(trigger.textContent).toContain('Low')
  expect(slider.getAttribute('aria-valuetext')).toBe('Low')
  refreshing = true
  runtime.remote.emit('settings/document-updated', ['agent-default-model', 1])
  save.resolve(undefined)
  await settle()
  expect(panel.getAttribute('aria-busy')).toBe('true')
  expect(panel.getAttribute('data-feedback')).toBe('false')
  expect(within(panel).queryByRole('status')).toBeNull()
  expect(slider.getAttribute('aria-valuetext')).toBe('Low')
  expect(trigger.textContent).toContain('Low')
  refresh.resolve()
  await runtime.flush()
  expect(panel.getAttribute('aria-busy')).toBe('false')
})

it('opens on mouse hover only for all popovers, preserving focus across the gap and on dismissal', async () => {
  const { trigger, writes } = await renderSelectablePicker()
  const editor = document.createElement('input')
  document.body.append(editor)
  editor.focus()
  vi.useFakeTimers()
  onTestFinished(() => {
    vi.useRealTimers()
    editor.remove()
    document.body.removeAttribute('data-olumi-auto-popover')
  })
  const dwell = () => act(() => { vi.advanceTimersByTime(150) })
  const enter = (target: HTMLElement, pointerType = 'mouse') => fireEvent.pointerOver(target, { pointerType })
  const leave = (target: HTMLElement) => fireEvent.pointerOut(target, { pointerType: 'mouse' })
  for (const mode of ['off', 'account', 'all']) {
    document.body.dataset.olumiAutoPopover = mode
    enter(trigger, mode === 'all' ? 'touch' : 'mouse')
    dwell()
    expect(screen.queryByRole('dialog')).toBeNull()
    leave(trigger)
  }
  enter(trigger)
  leave(trigger)
  dwell()
  expect(screen.queryByRole('dialog')).toBeNull()
  enter(trigger)
  dwell()
  const panel = screen.getByRole('dialog')
  expect(document.activeElement).toBe(editor)
  leave(trigger)
  enter(panel)
  dwell()
  expect(screen.getByRole('dialog')).toBe(panel)
  leave(panel)
  dwell()
  expect(screen.queryByRole('dialog')).toBeNull()
  enter(trigger)
  dwell()
  fireEvent.keyDown(editor, { key: 'Escape' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(document.activeElement).toBe(editor)
  leave(trigger)
  enter(trigger)
  dwell()
  fireEvent.click(trigger)
  leave(trigger)
  dwell()
  expect(screen.getByRole('dialog')).toBeDefined()
  expect(writes).toEqual([])
})

it('cycles the advertised speeds without moving the effort, then carries the nearest tier', async () => {
  const { trigger, writes, clickSelection } = await renderSelectablePicker()
  fireEvent.click(trigger)
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('High')
  for (const current of ['Standard', 'Fast', 'Ultrafast', 'Standard', 'Fast']) {
    await clickSelection(screen.getByRole('button', { name: new RegExp(`^Current: ${current}`) }))
  }
  expect(writes.map(item => item.speed)).toEqual(['fast', 'ultrafast', 'standard', 'fast', 'ultrafast'])
  fireEvent.click(screen.getByRole('button', { name: 'Select model: GPT-6.2 Sol' }))
  await clickSelection(screen.getByRole('button', { name: 'GPT-6.2 Sol, Other channel' }))
  expect(writes.at(-1)).toMatchObject({ switchSpeed: 'fast', reasoningEffort: 'medium' })
  expect(screen.getByRole('slider').getAttribute('aria-valuetext')).toBe('Medium')
})

it('previews a drag without saving, rolls it back on Escape and commits once on release', async () => {
  const { trigger, writes, settle } = await renderSelectablePicker()
  fireEvent.click(trigger)
  const slider = screen.getByRole('slider')
  slider.getBoundingClientRect = () => new DOMRect(0, 0, 228, 32)
  const captures = new Set<number>()
  slider.setPointerCapture = (id) => { captures.add(id) }
  slider.hasPointerCapture = id => captures.has(id)
  slider.releasePointerCapture = (id) => { captures.delete(id) }
  const point = (type: string, clientX: number) => fireEvent(slider, new PointerEvent(type, {
    pointerId: 42, isPrimary: true, bubbles: true, button: 0, clientX,
  }))
  point('pointerdown', 110)
  expect(slider.hasPointerCapture(42)).toBe(true)
  expect(slider.getAttribute('aria-valuetext')).toBe('Medium')
  point('pointermove', 14)
  expect(slider.getAttribute('aria-valuetext')).toBe('Low')
  expect(fireEvent.keyDown(slider, { key: 'Escape' })).toBe(false)
  expect(slider.hasPointerCapture(42)).toBe(false)
  expect(slider.getAttribute('aria-valuetext')).toBe('High')
  expect(writes).toEqual([])
  point('pointerdown', 100)
  point('pointerup', 100)
  point('lostpointercapture', 100)
  await settle()
  expect(writes).toMatchObject([{ reasoningEffort: 'medium' }])
  expect(writes[0]).not.toHaveProperty('speed')
})

it('releases all speed slots and translations independently of the model picker and mounts once again', async () => {
  const { runtime, plugin, locale, right, trigger } = await renderSelectablePicker({ child: 'continuable' })
  const t = locale.bind('olumiModels')
  fireEvent.click(trigger)
  expect(screen.getByRole('button', { name: 'Current: Fast. Switch to Ultrafast' })).toBeDefined()
  await plugin.dispose()
  expect(t('menu.speed')).toBe('menu.speed')
  expect(right.queryByRole('status')).toBeNull()
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /Select model, current/ }))
  expect(screen.getByRole('menuitem', { name: /^Model/ })).toBeDefined()
  expect(screen.queryByRole('menuitem', { name: /^Speed:/ })).toBeNull()
  expect(runtime.slots.entries('conversation.input.model.pane')).toHaveLength(0)
  await runtime.mount(models)
  expect(t('menu.speed')).toBe('Speed')
  fireEvent.click(screen.getByRole('button', { name: /Select model, current/ }))
  expect(screen.getAllByRole('button', { name: /^Current: Fast/ })).toHaveLength(1)
})

it('backs out of the list before closing, leaving focus alone on an outside press', async () => {
  const { trigger, writes } = await renderSelectablePicker()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: /^Select model:/ }))
  const search = screen.getByRole('searchbox')
  fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
  fireEvent.keyDown(search, { key: 'ArrowDown' })
  fireEvent.keyDown(document.activeElement!, { key: 'End' })
  expect(document.activeElement?.getAttribute('aria-label')).toContain('Other channel')
  expect(fireEvent.keyDown(document.activeElement!, { key: 'Escape' })).toBe(false)
  expect(document.activeElement).toBe(screen.getByRole('button', { name: /^Select model:/ }))
  expect(fireEvent.keyDown(document.activeElement!, { key: 'Escape' })).toBe(false)
  expect(document.activeElement).toBe(trigger)
  fireEvent.click(trigger)
  fireEvent.pointerDown(document.body)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(writes).toEqual([])
})

it.each(['one-shot', 'unknown'] as const)('hides speed and model controls from %s children', async (child) => {
  const { right, childSelections, runtime } = await renderSpeedPicker({ child })
  await runtime.flush()
  expect(screen.queryByRole('button')).toBeNull()
  expect(right.queryByRole('status')).toBeNull()
  expect(childSelections).toEqual([])
})

it('cannot open speed controls from a locked picker', async () => {
  const { trigger, childSelections } = await renderSelectablePicker({ locked: true, child: 'continuable' })
  fireEvent.click(trigger)
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(childSelections).toEqual([])
})

it('recovers a failed initial catalog on open and reuses the ready directory on reopen', async () => {
  const { requests, writes } = await renderSpeedPicker({ failedLoads: 1 })
  const trigger = await screen.findByRole('button', { name: /Select model/ })
  fireEvent.click(trigger)
  expect(await screen.findByRole('button', { name: 'GPT-6.2 Sol, Other channel' })).toBeDefined()
  fireEvent.click(trigger)
  fireEvent.click(trigger)
  expect(requests()).toBe(2)
  expect(writes).toEqual([])
})

it('retries a failed catalog without committing a placeholder model', async () => {
  const { writes } = await renderSpeedPicker({ failedLoads: 2 })
  fireEvent.click(await screen.findByRole('button', { name: /Select model/ }))
  expect(await screen.findByText(/catalog offline/)).toBeDefined()
  fireEvent.click(screen.getByRole('button', { name: /Retry/i }))
  expect(await screen.findByRole('button', { name: 'GPT-6.2 Sol, Other channel' })).toBeDefined()
  expect(writes).toEqual([])
})

it('allows retry after a rejected transport without sticking in saving state', async () => {
  let offline = true
  const { trigger, clickSelection } = await renderSelectablePicker({ beforeSelect: async () => {
    if (offline) throw new Error('lost connection')
    return undefined
  } })
  fireEvent.click(trigger)
  const button = screen.getByRole('button', { name: /^Current: Standard/ })
  fireEvent.click(button)
  expect(await screen.findByText(/lost connection/)).toBeDefined()
  expect(button.getAttribute('aria-disabled')).toBe('false')
  offline = false
  await clickSelection(button)
  expect(screen.getByRole('button', { name: /^Current: Fast/ })).toBe(button)
})

it('ignores a late failure after changing the bound Session', async () => {
  const deferred = Promise.withResolvers<{ ok: false; error: { code: string; message: string } }>()
  const { trigger, runtime, seat } = await renderSelectablePicker({ beforeSelect: () => deferred.promise })
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('button', { name: /^Current: Standard/ }))
  const id = await runtime.sessions.add({ id: 'other-session' })
  await runtime.sessions.setProjection(id, 'modelSelection', { lastUsed: null, next: { provider: 'openai-codex', model: 'no-speed' } })
  const session = runtime.sessions.retain(id)
  await session.ready
  seat.update({ locked: false }, { session })
  fireEvent.click(await screen.findByRole('button', { name: /current No-speed model/ }))
  deferred.resolve({ ok: false, error: { code: 'gateway/internal', message: 'stale result' } })
  await runtime.flush()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.getByRole('button', { name: 'Select model: No-speed model' })).toBeDefined()
})

it('uses real effort limits and excludes speed from keyboard effort edits', async () => {
  const { trigger, writes, settle } = await renderSelectablePicker({ child: 'continuable' })
  fireEvent.click(trigger)
  const slider = screen.getByRole('slider')
  expect(slider.getAttribute('aria-valuemax')).toBe('3')
  for (const key of ['Home', 'ArrowUp', 'ArrowLeft', 'End', 'ArrowDown', 'ArrowRight']) {
    fireEvent.keyDown(slider, { key })
    await settle()
  }
  expect(writes.map(item => item.reasoningEffort)).toEqual(['low', 'medium', 'low', 'high', 'medium', 'high'])
  expect(writes.every(item => item.speed === undefined)).toBe(true)
  expect(screen.getByRole('button', { name: /^Current: Fast/ })).toBeDefined()
})

it('omits unsupported parameters and hides controls when the destination declares neither capability', async () => {
  const { trigger, clickSelection, writes } = await renderSelectablePicker()
  fireEvent.click(trigger)
  await clickSelection(screen.getByRole('button', { name: /^Current: Standard/ }))
  fireEvent.click(screen.getByRole('button', { name: /^Select model:/ }))
  await clickSelection(screen.getByRole('button', { name: 'No-speed model, OpenAI Codex' }))
  expect(screen.queryByRole('button', { name: /^Current:/ })).toBeNull()
  expect(screen.queryByRole('slider')).toBeNull()
  expect(writes.at(-1)).toEqual({ sessionId: 'codex-speed', provider: 'openai-codex', model: 'no-speed' })
})

it('keeps focus while a continuable child saves speed and localizes a stale choice', async () => {
  const failure = { ok: false, error: { code: 'model-selection/stale-model', message: 'host diagnostic' } } as const
  const pending = Promise.withResolvers<typeof failure>()
  let hold = true
  const { trigger, childSelections, clickSelection } = await renderSelectablePicker({
    child: 'continuable', beforeSelect: () => hold ? pending.promise : Promise.resolve(undefined),
  })
  fireEvent.click(trigger)
  const button = screen.getByRole('button', { name: /^Current: Fast/ })
  button.focus()
  fireEvent.click(button)
  expect(screen.getByRole('button', { name: /^Current: Ultrafast/ })).toBe(button)
  expect(trigger.querySelector('[data-model-speed="ultrafast"]')).not.toBeNull()
  expect(button.getAttribute('aria-disabled')).toBe('true')
  expect(document.activeElement).toBe(button)
  fireEvent.click(button)
  expect(childSelections).toMatchObject([{ speed: 'ultrafast' }])
  pending.resolve(failure)
  expect(await screen.findByText(dictionaries.en['error.speedStale'])).toBeDefined()
  expect(screen.getByRole('button', { name: /^Current: Fast/ })).toBe(button)
  expect(document.activeElement).toBe(button)

  hold = false
  await clickSelection(button)
  expect(screen.getByRole('button', { name: /^Current: Ultrafast/ })).toBe(button)
  expect(document.activeElement).toBe(button)
})
