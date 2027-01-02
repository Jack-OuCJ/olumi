/** The composer's single picker for the active Session. */
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type KeyboardEvent } from 'react'
import clsx from 'clsx'
import type {} from '@deepseek-ai/dsh-agent/types'
import type {} from '@deepseek-ai/dsh-client-ui-responsive/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { ModelCatalogModel, ModelProviderGroup, ModelReasoningEffort } from '@deepseek-ai/dsh-api-settings-controller/types'
import type { SessionSelectModelRequest } from '@deepseek-ai/dsh-api-session-controller/types'
import {
  IconChevronLeftOutlineRegular, IconPinFillRegular, IconPinOutlineRegular,
  Input, MenuSurface,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { ModelDirectoryState, ModelSelectInjected } from '@deepseek-ai/dsh-client-ui-model-selection/client'
import css from './ModelSpeed.module.css'
import { Bolt, EffortControl } from './EffortControl.tsx'

type Selection = Omit<SessionSelectModelRequest, 'sessionId'>
type Choice = { group: ModelProviderGroup; model: ModelCatalogModel }
type Pane = 'summary' | 'list' | { key: string; title: string }
type Props = PropsRuntime<'conversation.input.model.picker'> & PropsLocale<'olumiModels'> & InjectFace<PickerInjected>

/** Session actions and localized directory state supplied by registration. */
export interface PickerInjected {
  hooks: { directory: ModelSelectInjected['directory'] }
  modelText: TranslateNS<'model'>
  groupsFor: (groups: ModelDirectoryState['groups']) => ModelDirectoryState['groups']
  load: ModelSelectInjected['load']
  reload: () => Promise<void>
  select: (selection: Selection) => ReturnType<ModelSelectInjected['select']>
}

const PIN_KEY = 'olumi-ui:pinned-models'
const HOVER_DELAY = 100
function identity({ group, model }: Choice) { return JSON.stringify([group.id, model.id]) }
function pinsFromStorage(): string[] {
  const data: unknown = JSON.parse(localStorage.getItem(PIN_KEY) ?? '[]')
  return Array.isArray(data) ? data.filter((key): key is string => typeof key === 'string') : []
}

function levels({ group, model }: Choice) {
  const reasoning = model.reasoning
  const hideOff = group.id === 'deepseek-account' || group.id === 'deepseek-official'
  return reasoning?.efforts.filter(level => !hideOff || level.id !== 'off' || reasoning.defaultEffort === 'off') ?? []
}

function closestLevel(previous: readonly ModelReasoningEffort[], wanted: string | undefined, next: Choice) {
  const offered = levels(next)
  if (!offered.length || !wanted) return undefined
  if (offered.some(level => level.id === wanted)) return wanted
  const index = previous.findIndex(level => level.id === wanted)
  if (index < 0) return next.model.reasoning?.defaultEffort
  const common = offered.filter(level => previous.some(other => other.id === level.id))
  if (!common.length) return offered[Math.min(index, offered.length - 1)]?.id
  const distance = (level: ModelReasoningEffort) => Math.abs(previous.findIndex(item => item.id === level.id) - index)
  return common.reduce((best, level) => distance(level) <= distance(best) ? level : best).id
}

function ModelList({ props, groups, current, blocked, pick, report }: {
  props: Props
  groups: ModelDirectoryState['groups']
  current: Choice | undefined
  blocked: boolean
  pick: (choice: Choice) => void
  report: (message: string) => void
}) {
  const { modelSearch, modelText, t, renderMenuSlot, useMobile } = props
  const mobile = useMobile()
  const [query, setQuery] = useState('')
  const focusSearch = useCallback((node: HTMLInputElement | null) => {
    if (!mobile) node?.focus()
  }, [mobile])
  const updateQuery = useCallback((event: ChangeEvent<HTMLInputElement>) => { setQuery(event.target.value) }, [])
  const [pins, setPins] = useState(() => {
    try { return pinsFromStorage() } catch (_error) { return [] }
  })
  const search = useMemo(() => modelSearch(groups), [groups, modelSearch])
  const choices = useMemo(() => {
    const indices = new Map(pins.map((key, i) => [key, i]))
    return search(query).map(choice => ({ ...choice, rank: indices.get(identity(choice)) ?? pins.length }))
      .sort((a, b) => a.rank - b.rank)
  }, [search, query, pins])
  const list = useRef<HTMLDivElement>(null)
  const refocus = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    const pin = refocus.current
    if (pin === null) return
    refocus.current = null
    pin.focus({ preventScroll: true })
    pin.scrollIntoView({ block: 'nearest' })
  }, [pins])
  function toggle(key: string, button: HTMLButtonElement) {
    try {
      const saved = pinsFromStorage()
      const rest = saved.filter(pin => pin !== key)
      const updated = pins.includes(key) ? rest : [key, ...rest]
      localStorage.setItem(PIN_KEY, JSON.stringify(updated))
      refocus.current = button
      setPins(updated)
    } catch (_error) {
      report(t('error.pin'))
    }
  }
  function navigate(event: KeyboardEvent) {
    if (event.nativeEvent.isComposing || Reflect.get(event.nativeEvent, 'keyCode') === 229) return
    const target = event.target as HTMLElement
    const fromSearch = target.tagName === 'INPUT'
    if (fromSearch && event.key === 'Enter') {
      event.preventDefault()
      if (!blocked && choices[0]) pick(choices[0])
      return
    }
    if (fromSearch && event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
    const buttons = list.current?.querySelectorAll<HTMLButtonElement>(target.hasAttribute('data-pin') ? '[data-pin]' : '[data-pick]')
    if (!buttons?.length) return
    const index = Array.from(buttons).findIndex(button => button === target)
    let next: number
    switch (event.key) {
      case 'ArrowDown': next = index + 1; break
      case 'ArrowUp': next = index < 0 ? -1 : index - 1; break
      case 'Home': next = 0; break
      case 'End': next = -1; break
      default: return
    }
    event.preventDefault()
    buttons[(next + buttons.length) % buttons.length]?.focus()
  }
  return <div className={css.browser} onKeyDown={navigate}>
    <Input ref={focusSearch}
      className={clsx(css.search)} type="text" role="searchbox" aria-label={modelText('search.placeholder')}
      placeholder={modelText('search.placeholder')} value={query} onChange={updateQuery} />
    <div className={css.results} ref={list}>
      {choices.map((choice) => {
        const { group, model, rank } = choice
        const key = identity(choice)
        const pinned = rank < pins.length
        const selected = current !== undefined && key === identity(current)
        const name = t('list.choice', { model: model.name, provider: group.name })
        const pinAction = t(pinned ? 'list.unpin' : 'list.pin', { name })
        return <div key={key} className={css.row} data-pinned={pinned} data-selected={selected}>
          <button type="button" className={css.pick} data-pick="" aria-label={name} title={name}
            aria-pressed={selected} aria-disabled={blocked} onClick={() => { if (!blocked) pick(choice) }}>
            <span className={css.name}>{renderMenuSlot('conversation.input.model.label', {
              provider: { id: group.id, name: group.name }, model, placement: 'option', selected,
            }, { fallback: model.name })}</span>
            <span className={css.provider}>{group.name}</span>
          </button>
          <button type="button" className={css.pin} data-pin="" aria-pressed={pinned} aria-label={pinAction} title={pinAction}
            onClick={(event) => { toggle(key, event.currentTarget) }}>
            {pinned ? <IconPinFillRegular size={14} /> : <IconPinOutlineRegular size={14} />}
          </button>
        </div>
      })}
      {!choices.length && <div role="status" className={css.notice}>{modelText(query ? 'search.empty' : 'empty.models')}</div>}
    </div>
  </div>
}

/**
 * Render one anchored dialog; selected values come from the live Session projection.
 * @param props - Session-scoped picker capabilities and menu extensions.
 * @returns The combined trigger with its optional panel.
 */
export function ModelPicker(props: Props) {
  const { t, modelText, locked, groupsFor, select, reload, useDirectory, useProjection, useDocumentPortal, renderMenuSlot } = props
  const state = useDirectory(snapshot => snapshot)
  const projection = useProjection('modelSelection', value => value)
  // The directory retains its previous selection while a settings change reloads the catalog.
  const selected = projection?.next ?? state.current
  const preview = state.pending && state.pending.provider === selected?.provider && state.pending.model === selected.model
    ? state.pending : null
  const groups = useMemo(() => groupsFor(state.groups), [state.groups, groupsFor, t])
  const group = groups.find(item => item.id === selected?.provider)
  const model = group?.models.find(item => item.id === selected?.model)
  const current = useMemo(() => group && model ? { group, model } : undefined, [group, model])
  const offered = useMemo(() => current ? levels(current) : [], [current])
  const savedEffort = selected?.reasoningEffort
  const withdrawn = !!model && savedEffort !== undefined && !model.reasoning?.efforts.some(item => item.id === savedEffort)
  // Only a previous catalog for this exact route knows where a removed rung used to be.
  const [lastValid, setLastValid] = useState<Choice>()
  useEffect(() => {
    if (state.status === 'ready' && !withdrawn && current && current.model !== lastValid?.model) setLastValid(current)
  }, [current, lastValid, state.status, withdrawn])
  let effective = preview?.reasoningEffort ?? savedEffort ?? model?.reasoning?.defaultEffort
  if (withdrawn && current) {
    const previous = lastValid && identity(lastValid) === identity(current) ? levels(lastValid) : []
    effective = closestLevel(previous, savedEffort, current) ?? current.model.reasoning?.defaultEffort ?? offered[0]?.id
  }
  const caption = withdrawn ? t('trigger.reselect') : offered.find(item => item.id === effective)?.name
  const speeds = model?.speeds ?? []
  const preference = preview?.speed ?? projection?.speed
  const speed = preference && speeds.includes(preference) ? preference : 'standard'
  const next = speeds.length > 1 ? speeds[(speeds.indexOf(speed) + 1) % speeds.length] : undefined
  const name = model?.name ?? modelText(state.status === 'loading' ? 'trigger.loading' : 'trigger.fallback')
  const [view, setPane] = useState<Pane | 'hover' | null>(null)
  const hovering = view === 'hover'
  const pane = hovering ? 'summary' : view
  const [error, report] = useState('')
  const panel = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const modelButton = useRef<HTMLButtonElement>(null)
  const pending = useRef(false)
  const id = useId()
  const anchor: CSSProperties & Record<'--olumi-model-anchor', string> = { '--olumi-model-anchor': `--olumi-model-${id.replace(/[^\w-]/g, '')}` }
  const Portal = useDocumentPortal()
  const loading = state.status === 'loading' || state.status === 'idle'
  const showLoading = loading && !current
  const blocked = locked || loading || state.pending !== null || state.routable === null
  const unavailable = state.routable === false && state.current !== null
  const catalogIssue = !!state.error || state.failures.length > 0 || unavailable
  const open = pane !== null && !locked
  const timer = useRef<number | undefined>(undefined)
  const cancelHover = useCallback(() => { window.clearTimeout(timer.current) }, [])
  useEffect(() => cancelHover, [cancelHover, locked, view])
  function show(mode: 'hover' | 'summary' | 'list') {
    trigger.current?.ownerDocument.dispatchEvent(new CustomEvent('olumi:composer-popup', { detail: 'model' }))
    setPane(mode)
    props.load()
  }
  function leave() {
    cancelHover()
    if (hovering) timer.current = window.setTimeout(() => setPane(value => value === 'hover' ? null : value), HOVER_DELAY)
  }
  function close() { setPane(null); trigger.current?.focus({ preventScroll: true }) }
  useEffect(() => {
    if (!open || !trigger.current) return
    const doc = trigger.current.ownerDocument
    const outside = (event: Event) => {
      const node = event.target as Node
      if (!panel.current?.contains(node) && !trigger.current?.contains(node)) setPane(null)
    }
    const dismiss = () => { setPane(null) }
    const escapePreview = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented) dismiss()
    }
    if (hovering) doc.addEventListener('keydown', escapePreview)
    doc.addEventListener('pointerdown', outside, true)
    doc.addEventListener('focusin', outside, true)
    doc.addEventListener('olumi:composer-popup', dismiss)
    return () => {
      doc.removeEventListener('keydown', escapePreview)
      doc.removeEventListener('pointerdown', outside, true)
      doc.removeEventListener('focusin', outside, true)
      doc.removeEventListener('olumi:composer-popup', dismiss)
    }
  }, [open, hovering])
  useEffect(() => {
    if (locked) { setPane(null); return }
    if (hovering) return
    if (pane === 'summary') modelButton.current?.focus({ preventScroll: true })
    else if (pane && !panel.current?.contains(document.activeElement)) panel.current?.focus({ preventScroll: true })
  }, [locked, pane, hovering])
  function escape(event: KeyboardEvent) {
    if (!open || event.nativeEvent.isComposing || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    if (pane === 'summary') close()
    else if (pane === 'list') setPane('summary')
    else setPane('list')
  }
  const save = useCallback(async (selection: Selection) => {
    if (blocked || pending.current) return
    pending.current = true
    const origin = panel.current
    report('')
    try {
      const result = await select(selection)
      if (!trigger.current) return
      if (result?.ok === true) {
        if (origin && panel.current === origin) setPane(value => value === 'list' ? 'summary' : value)
      } else if (result?.ok === false) {
        const { code, message } = result.error
        switch (code) {
          case 'session/writer-held': report(modelText('error.sessionInUse')); break
          case 'model-selection/stale-model': report(t('error.speedStale')); break
          case 'model-selection/unsupported-speed': report(t('error.speedUnsupported')); break
          default: report(modelText('error.action', { message: `${code}: ${message}` }))
        }
      } else report(t('error.unavailable'))
    } catch (reason) {
      if (trigger.current) report(modelText('error.action', { message: String(reason) }))
    } finally { pending.current = false }
  }, [blocked, modelText, select, t])
  const pick = useCallback((choice: Choice) => {
    const sameRoute = current && identity(choice) === identity(current)
    if (sameRoute && !withdrawn) { setPane('summary'); return }
    const effort = closestLevel(offered, effective, choice)
    const speeds = choice.model.speeds
    let switchSpeed = speed
    if (speed === 'ultrafast' && !speeds?.includes(speed)) switchSpeed = 'fast'
    void save({ provider: choice.group.id, model: choice.model.id,
      ...effort === undefined ? {} : { reasoningEffort: effort },
      ...!sameRoute && speeds?.includes(switchSpeed) ? { switchSpeed } : {},
    })
  }, [current, offered, effective, speed, save, withdrawn])
  const browse = useCallback(() => { setPane('list') }, [])
  const cycle = useCallback((speed: NonNullable<Selection['speed']>) => {
    if (state.current) void save({ ...state.current, speed })
  }, [save, state.current])
  const commit = useCallback((reasoningEffort: string) => {
    if (state.current) void save({ ...state.current, reasoningEffort })
  }, [save, state.current])
  const controls = { locked: blocked, dismiss: close, reportFailure: report }
  const back = () => { setPane(pane === 'list' ? 'summary' : 'list') }
  let label = modelText('trigger.aria', { model: name })
  if (withdrawn && caption) label = `${label} · ${caption} · ${t('error.effortChanged')}`
  else if (caption) label = modelText('trigger.ariaEffort', { model: name, effort: caption })
  return <div className={css.root} onKeyDown={escape}>
    <button ref={trigger} type="button" data-olumi-model-trigger="" className={css.trigger} style={anchor}
      title={open ? undefined : label} aria-label={label} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      onPointerEnter={(event) => {
        cancelHover()
        const button = event.currentTarget
        if (event.pointerType !== 'mouse' || event.buttons || open || locked || !current) return
        timer.current = window.setTimeout(() => {
          if (button.isConnected && !button.disabled && button.ownerDocument.body.dataset.olumiAutoPopover === 'all') show('hover')
        }, HOVER_DELAY)
      }} onPointerLeave={leave} onPointerDown={cancelHover}
      disabled={locked} onClick={() => {
        cancelHover()
        if (hovering) { setPane('summary'); return }
        if (open) { close(); return }
        show(current ? 'summary' : 'list')
      }}>
      {speed !== 'standard' && <Bolt speed={speed} size={13} />}
      <span className={css.name}>{name}</span>
      {caption && <span className={css.caption}>{caption}</span>}
    </button>
    {open && <Portal>
      <MenuSurface ref={panel} role="dialog" id={id} tabIndex={-1} data-model-menu="" className={css.panel}
        onPointerEnter={cancelHover} onPointerLeave={leave}
        data-view={typeof pane === 'string' ? pane : 'detail'} aria-label={modelText('menu.aria')} style={anchor}
        data-feedback={catalogIssue || !!error || showLoading || withdrawn}
        aria-busy={loading || state.pending !== null}>
        {pane === 'summary' ? <EffortControl key={current && identity(current)} modelRef={modelButton}
          steps={offered} index={offered.findIndex(item => item.id === effective)}
          speed={speed} next={next} disabled={blocked} speedDisabled={withdrawn} model={name} label={modelText('menu.effort')} t={t}
          browse={browse} cycle={cycle} commit={commit} /> : <>
          <div className={css.header}>
            <button type="button" className={css.back} onClick={back} aria-label={t('list.back')}><IconChevronLeftOutlineRegular size={14} /></button>
            {pane === 'list' ? t('list.title') : pane.title}
          </div>
          {pane === 'list' ? <>
            <ModelList props={props} groups={groups} current={current} blocked={blocked} pick={pick} report={report} />
            {renderMenuSlot('conversation.input.model.options', { ...controls, openPane: setPane })}
          </> : <div className={css.detail}>{renderMenuSlot('conversation.input.model.pane', controls, { entryKey: pane.key })}</div>}
        </>}
        {showLoading && <div role="status" className={css.notice}>{modelText('status.loading')}</div>}
        {withdrawn && !showLoading && <div role="alert" className={css.notice}>{t('error.effortChanged')}</div>}
        {error && <div role="alert" className={css.notice}>{error}</div>}
        {catalogIssue && <div className={css.notice} role="alert">
          {state.error ?? (unavailable ? t('error.unavailable') : null)}
          {state.failures.map(({ id, name, message }) => <div key={id}>{modelText('warning.groupLoad', { name, message })}</div>)}
          <button type="button" disabled={loading} onClick={() => { report(''); void reload() }}>{modelText('retry')}</button>
        </div>}
      </MenuSurface>
    </Portal>}
  </div>
}
