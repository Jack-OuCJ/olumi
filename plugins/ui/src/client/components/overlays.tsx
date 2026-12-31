/** Host-managed modal and menu layers, including keyboard and focus ownership. */
import { Button, Menu, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { ComponentProps, ReactNode } from 'react'
import css from './controls.module.css'

/**
 * @param props - Controlled dialog with caller-owned actions, including cancel.
 * @returns A titled, scrollable form surface with persistent actions.
 */
export function Dialog({ title, open, onClose, children, actions, wide }: {
  title: string
  open: boolean
  onClose: () => void
  children: ReactNode
  actions: ReactNode
  wide?: boolean
}) {
  return <Modal headless open={open} onClose={onClose} title={title} className={(wide ? css.wide : css.dialog) ?? ''}>
    <h2 className={css.heading}>{title}</h2>
    <div className={css.body}>{children}</div>
    <footer className={css.actions}>{actions}</footer>
  </Modal>
}

/**
 * @param props - Controlled menu and its button. Supply menu rows as children or items.
 * @returns The host Menu's anchored MenuSurface portal, including its flip and clamp rules.
 */
export function Popover({ trigger, onOpen, open, onClose, ...content }: Pick<ComponentProps<typeof Menu>,
  'open' | 'onClose' | 'items' | 'search' | 'selectedId' | 'onSelect' | 'children' | 'side' | 'align'> & {
  trigger: Omit<ComponentProps<typeof Button>, 'onClick' | 'onKeyDown' | 'type'>
  onOpen: () => void
}) {
  return <Menu {...content} compact portal autoFocus open={open} onClose={onClose}
    className={css.anchor} listClassName={css.popup}
    anchor={<Button {...trigger} aria-expanded={open} aria-haspopup="menu" onClick={open ? onClose : onOpen}
      onKeyDown={event => {
        if (!open && event.key === 'ArrowDown' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          onOpen()
        }
      }} />}
  />
}
