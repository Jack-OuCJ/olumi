/** Presentation only: the caller owns editor, send and model selection. */
import type { ReactNode } from 'react'
import css from './layouts.module.css'

/**
 * @param props - Context selectors, editor, optional tools, model and send action.
 * @returns A centered workbench with wrapping context and a trailing send control.
 */
export function ComposerLayout({ context, children, tools, model, send }: {
  context: ReactNode
  children: ReactNode
  tools?: ReactNode
  model: ReactNode
  send: ReactNode
}) {
  return <div className={css.composer}>
    <div className={css.context}>{context}</div>
    <div className={css.editor}>
      <div className={css.input}>{children}</div>
      <div className={css.toolbar}>
        {tools && <div className={css.tools}>{tools}</div>}
        <div className={css.model}>{model}</div>
        <div className={css.trailing}>{send}</div>
      </div>
    </div>
  </div>
}
