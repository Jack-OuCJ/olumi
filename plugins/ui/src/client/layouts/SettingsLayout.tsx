/** Settings page and task groups share the host scroll container. */
import { useId, type ReactNode } from 'react'
import css from './layouts.module.css'

interface SectionProps {
  title: string
  children: ReactNode
}

/**
 * @param props - Page title and settings groups.
 * @returns A named section constrained to the settings column.
 */
export function SettingsLayout({ title, children }: SectionProps) {
  const id = useId()
  return <section className={css.settings} aria-labelledby={id}>
    <h2 id={id}>{title}</h2>
    {children}
  </section>
}

/**
 * @param props - One task title and its related fields.
 * @returns A labeled group inside the settings column.
 */
export function SettingsGroup({ title, children }: SectionProps) {
  const id = useId()
  return <section className={css.group} aria-labelledby={id}>
    <h3 id={id}>{title}</h3>
    <div className={css.fields}>{children}</div>
  </section>
}
