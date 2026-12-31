/** Shared alignment for list items and the label inside a host menu row. */
import type { ReactNode } from 'react'
import css from './layouts.module.css'

/**
 * @param props - Optional leading icon and trailing action flank the two text columns.
 * @returns A row that preserves full accessible text and truncates the description first.
 */
export function ListRow({ label, description, icon, children }: {
  label: string
  description?: string | undefined
  icon?: ReactNode
  children?: ReactNode
}) {
  return <span className={css.listRow}>
    {icon && <span aria-hidden className={css.icon}>{icon}</span>}
    <span className={css.label} title={label}>{label}</span>
    {description && <span className={css.description} title={description}>{description}</span>}
    {children && <span className={css.trailing}>{children}</span>}
  </span>
}
