/** Controlled selection; only the transient popup belongs to the control. */
import { useCallback, useId, useMemo, useState, type ReactNode } from 'react'
import { TextSearchIndex } from '@deepseek-ai/dsh-util-text-search'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ListRow } from '../layouts/ListRow.tsx'
import { Popover } from './overlays.tsx'
import css from './controls.module.css'

/** Each value is unique within a picker and independent of its localized label. */
export interface Choice {
  value: string
  label: string
  description?: string
  disabled?: boolean
  icon?: ReactNode
}

/** The caller supplies the current value, validation result and localized labels. */
export interface SelectProps {
  label: string
  value: string
  options: readonly Choice[]
  onChange: (value: string) => void
  disabled?: boolean
  /** Suppress reopening during a write without losing the menu's return focus. */
  busy?: boolean
  error?: string | undefined
}

/**
 * @param props - Fixed choices and the current value.
 * @returns A keyboard-operable choice menu.
 */
export function Select(props: SelectProps) {
  return <Picker {...props} />
}

/**
 * @param props - Available contexts, with optional leading icons.
 * @returns A compact trigger showing the active context.
 */
export function ContextPicker(props: SelectProps) {
  return <Picker {...props} contextual />
}

/**
 * @param props - Choices, localized empty result and permission to submit a typed value.
 * @returns A searchable menu with explicit selection, never a change on blur.
 */
export function Combobox(props: SelectProps & { emptyLabel: string; allowCustom?: boolean }) {
  return <Picker {...props} />
}

function Picker({ label, value, options, onChange, disabled, busy, error, emptyLabel, allowCustom, contextual }: SelectProps & {
  emptyLabel?: string
  allowCustom?: boolean
  contextual?: boolean
}) {
  const [query, setQuery] = useState<string | null>(null)
  // The host composition observer lives for the duration of this close callback.
  const close = useCallback(() => { setQuery(null) }, [])
  const index = useMemo(() => emptyLabel === undefined ? null : new TextSearchIndex(options, item => ({
    fuzzy: [item.label, item.value], substring: item.description ? [item.description] : [],
  })), [options, emptyLabel])
  const typed = query?.trim() ?? ''
  const matches = typed ? index?.search(typed) ?? options : options
  const offerCustom = allowCustom && typed !== '' && !options.some(option =>
    [option.value, option.label].some(text => text.localeCompare(typed, undefined, { sensitivity: 'accent' }) === 0))
  const choices: readonly Choice[] = offerCustom ? [...matches, { value: typed, label: typed }] : matches
  const errorId = useId()
  const selected = options.find(option => option.value === value)
  const current = selected?.label ?? (value || label)
  const unavailable = disabled || (options.length === 0 && emptyLabel === undefined)
  if ((unavailable || busy) && query !== null) close()
  return <span className={css.picker}>
    <Popover open={query !== null && !unavailable && !busy} onOpen={() => { if (!busy) setQuery('') }} onClose={close}
      selectedId={value} onSelect={next => { close(); onChange(next) }}
      search={emptyLabel === undefined ? undefined : { label, value: query ?? '', onChange: setQuery, emptyMessage: emptyLabel }}
      items={choices.map(option => ({
        id: option.value, icon: option.icon, disabled: !!option.disabled,
        label: <ListRow label={option.label} description={option.description} />,
      }))}
      trigger={{
        className: css.trigger, variant: contextual ? 'ghost' : 'outline', disabled: unavailable, 'aria-disabled': busy,
        size: contextual ? 'sm' : 'md', icon: selected?.icon,
        'aria-label': `${label}: ${current}`, title: current,
        'aria-invalid': !!error, 'aria-describedby': error ? errorId : undefined,
        children: <><span className={css.value}>{current}</span><IconChevronDownOutlineRegular aria-hidden size={14} /></>,
      }} />
    {error && <span id={errorId} role="alert" className={css.error}>{error}</span>}
  </span>
}
