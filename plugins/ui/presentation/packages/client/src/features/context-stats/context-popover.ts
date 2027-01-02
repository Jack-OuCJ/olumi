import * as React from 'react'
import { createRoot } from 'react-dom/client'
import type { PanelContext, PanelContextKind, PanelContextDetail } from '../../../../contracts/src/session-panel.ts'
import type { ThresholdAction, ThresholdState } from '../../../../contracts/src/compaction.ts'
import { SESSION_THRESHOLD_PATH } from '../../../../contracts/src/routes.ts'
import { readHostJson } from '../../../../engine/src/resource.ts'
import { followPanel, refreshPanel, type PanelReading } from '../session-panel/session-panel-data'
import { requestCompaction } from '../session-panel/compact-offer'
import { inPageBox, pageViewport } from '../../shared/page-zoom'
import { copy } from './copy'

const h = React.createElement
const categories = ['conversation', 'calls', 'reasoning', 'tools', 'mcp', 'system', 'skills', 'attachment', 'injection'] as const
const groups = ['mcp', 'memory', 'skills', 'deferred'] as const
const presets = [30, 40, 50, 60, 70, 80, 90]
const share = (n: number | undefined, size: number) => {
  if (n === undefined || !size) return copy('unknown')
  const value = n * 100 / size
  return value > 0 && value < 0.1 ? '<0.1%' : `${Math.round(value * 10) / 10}%`
}

function containKeys(event: React.KeyboardEvent<HTMLElement>) {
  const list = event.currentTarget
  const by = { ArrowUp: -36, ArrowDown: 36, PageUp: -list.clientHeight, PageDown: list.clientHeight,
    Home: -list.scrollHeight, End: list.scrollHeight, ' ': event.shiftKey ? -list.clientHeight : list.clientHeight }
  if (!Object.hasOwn(by, event.key) || event.metaKey || event.altKey || event.ctrlKey) return
  event.preventDefault()
  event.stopPropagation()
  list.scrollTop += by[event.key as keyof typeof by]
}

function detail(group: typeof groups[number], rows: readonly PanelContextDetail[] | undefined, size: number) {
  const long = rows !== undefined && rows.length > 12
  const label = copy(group)
  return h('details', { key: group, onToggle(event: React.SyntheticEvent<HTMLDetailsElement>) {
    const section = event.currentTarget
    const panel = section.closest<HTMLElement>('[data-olumi-context]')
    if (!section.open || !panel) return
    const box = section.getBoundingClientRect(), area = panel.getBoundingClientRect()
    if (box.bottom > area.bottom) panel.scrollTop += Math.max(0, Math.min(box.bottom - area.bottom + 8, box.top - area.top - 8))
  } }, h('summary', null, label, h('span', null, rows?.length ?? copy('unknown'))),
  rows?.length ? h('ul', { 'aria-label': label, tabIndex: long ? 0 : undefined, onKeyDown: long ? containKeys : undefined },
    rows.map((row, index) => {
      const name = row.source ? `${row.source} · ${row.name}` : row.name
      const kind = row.kind === 'tool-result' || row.kind === 'tool-call' ? 'calls' : row.kind
      const purpose = row.description || copy(group === 'memory' ? 'memoryPurpose' : 'unknown')
      return h('li', { key: `${name}:${index}` }, name,
        h('span', null, group === 'deferred' ? copy('unloaded') : share(row.tokens, size)),
        h('small', null, group === 'memory' ? `${purpose} · ${copy(kind)}` : purpose))
    })) : null)
}

interface Props {
  id: string
  reading: PanelReading
  lifetime: AbortSignal
}

/** A write cannot be superseded by the previous poll or adopted by a new session. */
function Threshold({ id, policy, lifetime }: { id: string; policy?: ThresholdState; lifetime: AbortSignal }) {
  const [custom, setCustom] = React.useState<string | null>(null)
  const [busy, setBusy] = React.useState(false)
  const [notice, setNotice] = React.useState('')
  const select = React.useRef<HTMLSelectElement>(null)
  const input = React.useRef<HTMLInputElement>(null)
  const percent = policy?.percent
  const max = policy?.maxPercent ?? 95
  const choices = typeof percent === 'number' && !presets.includes(percent) ? [...presets, percent].sort((a,b) => a - b) : presets
  const running = policy?.status === 'compacting'
  const blocked = policy?.status === 'blocked'
  const cancel = () => { setCustom(null); setNotice(''); select.current?.focus({ preventScroll: true }) }
  const send = async (action: ThresholdAction | 'manual') => {
    if (busy || lifetime.aborted) return
    setBusy(true)
    setNotice('')
    try {
      if (action === 'manual') {
        const result = await requestCompaction(id)
        if (!lifetime.aborted && !result.ok) setNotice(copy('failed'))
      } else {
        const reply = await readHostJson(`${SESSION_THRESHOLD_PATH}?id=${encodeURIComponent(id)}`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(action),
        })
        if (lifetime.aborted) return
        const state = reply?.policy as ThresholdState | undefined
        if (!reply?.ok || !state) setNotice(copy('unavailable'))
        else if (state.error) setNotice(copy(state.error))
        else setCustom(null)
      }
    } catch (error) {
      if (!lifetime.aborted) setNotice(copy(action === 'manual' ? 'failed' : 'persistence'))
    } finally {
      refreshPanel(id)
      if (!lifetime.aborted) setBusy(false)
    }
  }
  const invalid = policy?.error === 'budget' || (percent != null && percent > max)
  const hint = invalid ? '' : (percent == null ? copy('autoHint') : copy('explicitHint', { value: `${percent}%` }))
  const state = policy && policy.status !== 'idle' ? copy(policy.status) : ''
  const error = notice || (policy?.error ? copy(policy.error) : '')
  const selected = percent == null ? 'auto' : String(percent)
  return h('section', null,
    h('label', null, copy('policy'), h('select', {
      ref: select, disabled: busy || running || !policy, value: custom !== null ? 'custom' : selected,
      onChange(event: React.ChangeEvent<HTMLSelectElement>) {
        const value = event.target.value
        if (value === 'custom') {
          setCustom(percent == null ? '' : String(percent))
          requestAnimationFrame(() => input.current?.select())
        } else {
          setCustom(null)
          void send({ percent: value === 'auto' ? null : Number(value) })
        }
      },
    }, h('option', { value: 'auto' }, policy ? copy('auto') : copy('unknown')),
    choices.map(n => h('option', { key: n, value: n, disabled: n > max }, `${n}%`)), h('option', { value: 'custom' }, copy('custom')))),
    custom === null ? null : h('form', { noValidate: true, onSubmit(event: React.FormEvent) {
      event.preventDefault()
      const n = Number(custom)
      if (!/^\d+$/.test(custom) || n < 20 || n > 95) setNotice(copy('invalid'))
      else if (n > max) setNotice(copy('budget'))
      else void send({ percent: n })
    } }, h('input', { ref: input, inputMode: 'numeric', value: custom, 'aria-label': copy('custom'), disabled: busy,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => setCustom(e.target.value) }), '%',
    h('button', { type: 'submit', disabled: busy }, copy('apply')),
    h('button', { type: 'button', 'data-cancel-custom': '', onClick: cancel }, copy('billingTableCancel'))),
    h('p', null, policy ? hint : copy('unavailable'), policy && max < 95 ? ` ${copy('limit', { value: `${max}%` })}` : null),
    h('div', { role: 'status' }, error, state && ` ${state}`,
      blocked && h('button', { type: 'button', disabled: busy, onClick: () => void send('retry') }, copy('retry'))),
    h('button', { type: 'button', disabled: busy || running || blocked, onClick: () => void send('manual') }, copy('manual')))
}

function rowsOf(context: PanelContext | null) {
  const values = new Map<PanelContextKind, number>(context?.parts.map(part => [part.kind, part.tokens]))
  const calls = values.get('tool-call'), results = values.get('tool-result')
  return categories.map((kind) => {
    if (kind !== 'calls') return { kind, tokens: values.get(kind) }
    return { kind, tokens: calls === undefined || results === undefined ? undefined : calls + results }
  })
}

/** The bar and legend always use the same denominator, including unused space. */
export function ContextContent({ id, reading, lifetime }: Props) {
  const { value, failed } = reading
  const context = failed ? null : value?.context ?? null
  const size = context?.window ?? 0
  const percent = failed || value?.policy?.error === 'budget' ? null : value?.policy?.percent
  const rows = rowsOf(context)
  const unavailable = failed || value ? copy('unknown') : copy('loading')
  const used = context ? share(context.used, size) : unavailable
  const remaining = context ? share(Math.max(0, size - context.used), size) : unavailable
  return h(React.Fragment, null,
    h('header', null, h('strong', null, copy('context')), h('small', null, context && copy('estimated'))),
    h('div', { className: 'olumi-balance' }, copy('used', { value: used }), h('span', null, copy('left', { value: remaining }))),
    h('div', { className: 'olumi-capacity', 'aria-hidden': true },
      h('div', null, rows.map(({ kind, tokens }) => tokens && size
        ? h('i', { key: kind, 'data-part': kind, style: { width: `${tokens * 100 / size}%` } }) : null)),
      percent != null && h('b', { style: { left: `${percent}%` } })),
    h(Threshold, { id, policy: failed ? undefined : value?.policy, lifetime }),
    h('dl', null, rows.map(({ kind, tokens }) => h('div', { key: kind },
      h('dt', { 'data-part': kind }, copy(kind)), h('dd', null, share(tokens, size))))),
    groups.map(group => detail(group, context?.details?.[group], size)))
}

/** One visible composer owns its button, its subscriptions and at most one dialog. */
export function connectContext(button: HTMLButtonElement, id: string, update: (value: number | null) => void) {
  let dialog: HTMLElement | null = null
  let root: ReturnType<typeof createRoot> | null = null
  let lifetime: AbortController | null = null
  let reading: PanelReading
  const render = () => {
    if (root && lifetime) root.render(h(ContextContent, { id, reading, lifetime: lifetime.signal }))
  }
  const stop = followPanel(id, (next) => {
    reading = next
    const data = next.failed ? null : next.value?.context
    const pct = data ? Math.min(100, Math.round(data.used * 100 / data.window)) : null
    const policy = next.value?.policy
    const status = policy && policy.status !== 'idle' ? copy(policy.status) : ''
    const label = copy('used', { value: pct === null ? copy('unknown') : `${pct}%` })
    button.setAttribute('aria-label', `${copy('context')}${label} ${status}`.trim())
    button.dataset.status = policy?.status ?? 'idle'
    button.title = status
    update(pct)
    render()
  })
  const position = () => {
    if (!dialog) return
    const anchor = inPageBox(button.getBoundingClientRect()), viewport = pageViewport()
    dialog.style.right = `${Math.max(8, Math.min(viewport.width - Math.min(360, viewport.width - 16) - 8, viewport.width - anchor.right))}px`
    dialog.style.bottom = `${viewport.height - anchor.top + 8}px`
    dialog.style.setProperty('--room', `${Math.max(0, anchor.top - 16)}px`)
  }
  const close = () => {
    lifetime?.abort()
    lifetime = null
    root?.unmount()
    root = null
    dialog?.remove()
    dialog = null
    button.setAttribute('aria-expanded', 'false')
  }
  const outside = (e: Event) => {
    if (e.target instanceof Node && !button.contains(e.target) && !dialog?.contains(e.target)) close()
  }
  const toggle = (event: MouseEvent) => {
    if (dialog) return close()
    document.dispatchEvent(new CustomEvent('olumi:composer-popup', { detail: 'context' }))
    dialog = document.createElement('div')
    dialog.dataset.olumiContext = ''
    dialog.setAttribute('role', 'dialog')
    dialog.setAttribute('aria-label', copy('context'))
    dialog.tabIndex = -1
    document.body.append(dialog)
    button.setAttribute('aria-expanded', 'true')
    position()
    lifetime = new AbortController()
    const options = { capture: true, signal: lifetime.signal }
    document.addEventListener('pointerdown', outside, options)
    document.addEventListener('focusin', outside, options)
    document.addEventListener('olumi:composer-popup', close, options)
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented) return
      e.preventDefault(); e.stopPropagation()
      const cancel = dialog?.querySelector<HTMLButtonElement>('[data-cancel-custom]')
      if (cancel) cancel.click()
      else { close(); button.focus({ preventScroll: true }) }
    }, options)
    window.addEventListener('resize', position, options)
    root = createRoot(dialog)
    render()
    refreshPanel(id)
    if (event.detail === 0) dialog.focus({ preventScroll: true })
  }
  button.addEventListener('click', toggle)
  return { id, position, dispose() { close(); stop(); button.removeEventListener('click', toggle) } }
}
