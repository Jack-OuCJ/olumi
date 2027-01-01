import * as React from 'react'
import type { Prefs } from '../../constants'
import { preferenceWritePatch, prefsRevision, readPrefs, savePrefs } from '../../core/prefs'
import { clampPrefs } from '../../../../contracts/src/prefs.ts'
import { copy } from './copy'

type Action = () => { patch: Partial<Prefs>, accepted?(): void }
interface Attempt { action: Action; fields: (keyof Prefs)[]; edit: boolean; transportFailed: boolean }

function baseline() {
  const initial = readPrefs()
  return { initial, revision: prefsRevision(), confirmed: initial }
}

/** A retry rebuilds its patch against the current form, not a stale record list. */
export function useSaveAction(onPending?: (pending: boolean) => void, editedRecord?: (prefs: Prefs) => unknown) {
  const generation = React.useRef(0)
  const pending = React.useRef(false)
  const queued = React.useRef<Action | null>(null)
  const burst = React.useRef(baseline())
  const dismissed = React.useRef(false)
  const [mode, setMode] = React.useState<'action' | 'edit' | null>(null)
  const [retry, setRetry] = React.useState<Attempt | null>(null)
  const [stale, setStale] = React.useState(false)
  React.useLayoutEffect(() => () => { generation.current++; queued.current = null }, [])

  function dismiss() {
    dismissed.current = true
    setStale(false)
    setRetry(null)
  }

  function unchanged(attempt: Attempt) {
    const now = readPrefs()
    // A scheme edit rebuilds the list from current preferences, so a different
    // record changing is not a conflict. Discrete list actions still check all.
    const value = (prefs: Prefs, key: keyof Prefs) => attempt.edit && editedRecord && key === 'paletteSchemes'
      ? editedRecord(prefs) : prefs[key]
    const matches = (base: Prefs) => attempt.fields.every(key => JSON.stringify(value(now, key)) === JSON.stringify(value(base, key)))
    const { initial, revision, confirmed } = burst.current
    if (matches(confirmed)) return true
    return attempt.transportFailed && revision !== undefined && prefsRevision() === revision && matches(initial)
  }

  // Only the latest complete draft waits behind an edit. Do not hand the form
  // another full record until it has published any recovery read for this one.
  async function run(action: Action, edit: boolean | 'scalar' = false, repeating = false) {
    // Independent scalar commits belong to the host's serial queue immediately.
    // Leaving the tab cancels their UI callbacks, not a committed gesture.
    if (pending.current && edit !== 'scalar') {
      if (edit) queued.current = action
      return
    }
    if (!pending.current && !repeating && !(edit && retry?.edit && canContinue())) burst.current = baseline()
    const series = burst.current
    pending.current = true
    dismissed.current = false
    onPending?.(true)
    const request = ++generation.current
    setMode(edit ? 'edit' : 'action')
    setStale(false)
    setRetry(null)
    while (true) {
      const attempt: Attempt = { action, fields: [], edit: !!edit, transportFailed: false }
      let accepted: (() => void) | undefined
      let saved = false
      try {
        const change = action()
        attempt.fields = Object.keys(change.patch) as (keyof Prefs)[]
        accepted = change.accepted
        const proposed = edit && clampPrefs({ ...readPrefs(), ...preferenceWritePatch(change.patch) })
        saved = await savePrefs(change.patch, () => { attempt.transportFailed = true }) !== null
        if (saved && proposed) series.confirmed = proposed
      } catch {
        // Local validation and transport errors keep the same draft available.
      }
      if (generation.current !== request) return
      if (queued.current) {
        action = queued.current
        queued.current = null
        // A different pending form write can defer publication of our success.
        // A published conflicting record, however, must never be overwritten.
        if (unchanged(attempt) || (saved && series.revision !== undefined && prefsRevision() === series.revision)) continue
        saved = false
        attempt.action = action
      }
      pending.current = false
      onPending?.(false)
      setMode(null)
      if (dismissed.current) return
      if (saved) accepted?.()
      else setRetry(attempt)
      return
    }
  }

  // Both retry and the next gesture must agree on whether the draft is current.
  function canContinue() {
    return !stale && (!retry || unchanged(retry))
  }

  function repeat() {
    if (!retry || pending.current || dismissed.current) return
    // A rejected mutation can refresh the mirror with another window's edit.
    // Never replay a complete old stack, record list or selection over it.
    if (!canContinue()) {
      setRetry(null)
      setStale(true)
      return
    }
    void run(retry.action, retry.edit, true)
  }

  const error = !stale && !retry ? null : React.createElement('div', { role: 'alert', className: 'dsh-claude-settings-error' },
    copy(stale ? 'changedElsewhere' : 'unavailable'), ' ',
    retry && React.createElement('button', { type: 'button', className: 'dsh-claude-settings-button', onClick: repeat }, copy('retry')),
  )
  return { busy: mode !== null, locked: mode === 'action', unsaved: stale || !!retry?.edit, canContinue, run, error, dismiss }
}
