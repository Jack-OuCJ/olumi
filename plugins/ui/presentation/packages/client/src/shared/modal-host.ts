import * as React from 'react'
import { useModalLayer } from '@deepseek-ai/dsh-client-ui-primitives/client'
import * as reactDom from 'react-dom/client'
import { registerPopover, unregisterPopover } from './popover'
import { Glyph } from './settings-glyphs'

/**
 * Shared modal host and dialog frame mounted on `<body>` above the settings
 * dialog: registers with the popover stack, delegates nested focus trapping and
 * focus restoration to the host's `useModalLayer` (D43), and plays the panel's
 * exit animation before unmounting (shared/modal-host.css).
 */

export const MODAL_BACKDROP_CLASS = 'dsh-claude-scheme-modal'
export const MODAL_PANEL_CLASS = 'dsh-claude-scheme-panel'
export const MODAL_CLOSE_CLASS = 'dsh-claude-scheme-close'
/** On the modal host node while its panel plays out. */
const LEAVING_ATTR = 'data-leaving'

export interface ModalHost<P> {
  /** Return a cleanup scoped to this opening, not a later replacement. */
  open(props: P): () => void
  /** Owner teardown cannot depend on the stylesheet still being mounted. */
  close(): void
}

/** Build a singleton modal opener and closer whose root registers under `name`. */
export function createModalHost<P extends object>(
  name: string,
  Body: (props: P & { close(): void }) => React.ReactElement | null,
): ModalHost<P> {
  let current: { node: HTMLElement, root: reactDom.Root, exiting: Element | null } | null = null

  const close = () => {
    if (current === null) return
    const { node, root, exiting } = current
    current = null
    if (exiting === null) unregisterPopover(name)
    else exiting.removeEventListener('animationend', finishExit)
    // An owner may be in a React commit. Unmount its separate root just after it.
    queueMicrotask(() => {
      root.unmount()
      node.remove()
    })
  }

  function finishExit(event: Event) {
    if (event.target === event.currentTarget) close()
  }

  // Keep the exiting root reachable until animationend or owner teardown.
  const dismiss = () => {
    if (current === null || current.exiting !== null) return
    const panel = current.node.querySelector(`.${MODAL_PANEL_CLASS}`)
    if (panel === null) return close()
    unregisterPopover(name)
    current.exiting = panel
    current.node.setAttribute(LEAVING_ATTR, '')
    panel.addEventListener('animationend', finishExit)
  }

  const open = (props: P) => {
    close()
    const node = document.createElement('div')
    node.className = 'dsh-claude-scheme-host'
    document.body.append(node)
    const root = reactDom.createRoot(node)
    current = { node, root, exiting: null }
    root.render(React.createElement(Body, { ...props, close: dismiss }))
    registerPopover(name, dismiss)
    return () => { if (current?.node === node) close() }
  }

  return { open, close }
}

/** Backdrop, dialog surface and corner close button shared across settings modals. */
export function ModalFrame(props: {
  label: string
  closeLabel: string
  panelClass?: string
  closeClass?: string
  close(): void
  children?: React.ReactNode
}) {
  const panel = React.useRef<HTMLDivElement>(null)
  useModalLayer(panel, true, props.close)
  const panelClass = props.panelClass === undefined ? MODAL_PANEL_CLASS : `${MODAL_PANEL_CLASS} ${props.panelClass}`
  const closeClass = props.closeClass === undefined ? MODAL_CLOSE_CLASS : `${MODAL_CLOSE_CLASS} ${props.closeClass}`
  return React.createElement(
    'div',
    {
      className: MODAL_BACKDROP_CLASS,
      onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
        event.stopPropagation()
        if (event.target === event.currentTarget) props.close()
      },
    },
    React.createElement(
      'div',
      { ref: panel, className: panelClass, tabIndex: -1, role: 'dialog', 'aria-modal': 'true', 'aria-label': props.label },
      props.children,
      React.createElement(
        'button',
        { type: 'button', className: closeClass, 'aria-label': props.closeLabel, onClick: props.close },
        React.createElement(Glyph, { name: 'close' }),
      ),
    ),
  )
}
