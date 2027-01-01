import { createElement as h, useCallback, useRef, type KeyboardEvent, type ReactNode } from 'react'
import type { SettingsTabId } from '../../core/feature'
import { copy } from './copy'
import { settingsTabIcon } from './settings-tab-icons'

const section = 'olumi-ui'
type Row = { id: string; label: string }

function reveal(button: HTMLButtonElement | null) {
  button?.scrollIntoView?.({ block: 'nearest' })
}

/** The settings shell owns selection, search lifetime, scrolling and modal focus. */
export interface Navigation {
  rows: readonly Row[]
  category?: string
  query: string
  select(id: string, category?: string): void
  clear(): void
  unavailable(): void
}

interface Props extends Navigation {
  active?: string
  icon(id: string): ReactNode
  bindSearch(section: string, input: HTMLInputElement | null): void
  search(query: string): void
}

/** Build one slot component per registration, sharing the form's category definitions. */
export function createNavigation(tabs: readonly { id: SettingsTabId; label(): string }[]) {
  return function SettingsNavigation({ active, rows, select, category, query, icon, bindSearch, search, clear }: Props) {
    const list = useRef<HTMLDivElement>(null)
    const connect = useCallback((input: HTMLInputElement | null) => bindSearch(section, input), [bindSearch])
    const group = rows.find(row => row.id === section)?.label
    const choices = rows.flatMap<Row & { category?: SettingsTabId }>(row => row.id === section
      ? tabs.map(tab => ({ ...row, category: tab.id, label: tab.label() }))
      : [{ ...row, category: undefined }])
    const current = choices.findIndex(row => row.id === active && (!row.category || row.category === (category ?? tabs[0].id)))
    function pick(index: number) {
      const { id, category } = choices[index]
      select(id, category)
    }
    function move(event: KeyboardEvent, index: number) {
      if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      const buttons = list.current?.querySelectorAll('button')
      if (!buttons?.length || !list.current?.clientWidth) return
      event.preventDefault()
      const step = event.key === 'ArrowUp' ? -1 : 1
      buttons[index < 0 ? Math.max(0, current) : (index + step + buttons.length) % buttons.length].focus()
    }
    return h('div', { 'data-settings-browser': '' },
      h('div', { 'data-settings-find': '' },
        h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, 'aria-hidden': true },
          h('circle', { cx: 10, cy: 10, r: 7 }), h('path', { d: 'M15 15l6 6' })),
        h('input', {
          ref: connect, type: 'search', value: query, 'aria-label': copy('searchSettings'), placeholder: copy('searchSettings'),
          autoComplete: 'off', spellCheck: false, 'data-modal-autofocus': '',
          onChange: event => search(event.currentTarget.value),
          onKeyDown: event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
            move(event, -1)
          },
        }),
        query && h('button', { type: 'button', onClick: clear, 'aria-label': copy('clearSearch') }, '×')),
      h('select', { 'aria-label': copy('category'), value: query.trim() ? '' : current, onChange: (event: React.ChangeEvent<HTMLSelectElement>) => pick(Number(event.currentTarget.value)) },
        query.trim() && h('option', { disabled: true, value: '' }, copy('category')),
        choices.map(({ id, category, label }, index) => h('option', { key: `${id}:${category}`, value: index },
          category && rows.some(row => row.label === label) ? `${group} · ${label}` : label))),
      h('div', { ref: list, 'data-settings-list': '' }, choices.map(({ id, category, label }, index) => {
        const selected = index === current
        const first = category === tabs[0].id
        return h('div', { key: `${id}:${category}`, 'data-group-end': category === tabs.at(-1)?.id ? '' : undefined },
          first && h('div', { 'data-settings-label': '' }, group),
          h('button', {
            type: 'button', 'aria-current': selected ? 'true' : undefined, title: label,
            ref: selected ? reveal : undefined,
            onClick: () => pick(index), onKeyDown: event => move(event, index),
          }, category ? settingsTabIcon(category) : icon(id), h('span', null, label)))
      })))
  }
}
