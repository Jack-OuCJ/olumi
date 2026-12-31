/** Field-level labels, errors and actionable recovery. */
import { Button, StateDot, type StateDotState } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { useId, type ReactNode } from 'react'
import css from './controls.module.css'

/**
 * @param props - Visible field label, supporting text, controls and optional save error.
 * @returns A named group that keeps errors with the controls at narrow widths.
 */
export function SettingsRow({ label, description, children, error }: {
  label: string
  description?: string | undefined
  children: ReactNode
  error?: string | undefined
}) {
  const id = useId()
  return <div className={css.field} role="group" aria-labelledby={id}
    aria-describedby={[description && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined}>
    <div className={css.row}>
      <div>
        <div id={id}>{label}</div>
        {description && <div id={`${id}-hint`} className={css.hint}>{description}</div>}
      </div>
      <div className={css.control}>
        <div className={css.inline}>{children}</div>
        {error && <div id={`${id}-error`} className={css.error} role="alert">{error}</div>}
      </div>
    </div>
  </div>
}

/**
 * @param props - State and its localized, visible meaning.
 * @returns A live status that does not depend on color.
 */
export function StatusIndicator({ state, label }: { state: StateDotState; label: string }) {
  return <span role="status" className={css.status}><StateDot state={state} />{label}</span>
}

interface MessageProps {
  title: string
  description?: string
  action?: { label: string; onClick: () => void; disabled?: boolean }
}

function Message({ title, description, action, empty }: MessageProps & { empty: boolean }) {
  return <div className={empty ? css.empty : css.feedback}>
    <div role={empty ? 'status' : 'alert'}>
      <strong>{title}</strong>
      {description && <div className={css.hint}>{description}</div>}
    </div>
    {action && <Button size="sm" variant="outline" disabled={action.disabled} onClick={action.onClick}>{action.label}</Button>}
  </div>
}

/**
 * @param props - Missing content, its reason and an optional next step.
 * @returns A centered empty state.
 */
export function EmptyState(props: MessageProps) {
  return <Message {...props} empty />
}

/**
 * @param props - Blocking error and optional recovery command.
 * @returns Persistent inline feedback, independent of the toast lifetime.
 */
export function Feedback(props: MessageProps) {
  return <Message {...props} empty={false} />
}
