/** Calendar archive receipts share the official notice overlay and presentation factory. */
import type { Context } from '@deepseek-ai/cordis'
import type { PropsLocale, PropsRenderFactories, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SectionTranslate } from './task-days.ts'

type Receipt = PropsRuntime<'workspace.toast', 'taskDayArchived' | 'taskDayArchiveFailed'>

function display(notice: Receipt, t: SectionTranslate) {
  const { workspaces } = notice
  if (notice.kind === 'taskDayArchiveFailed') {
    return { text: t(`archiveDay.${notice.reason}`, { workspaces }), tone: 'warning' as const }
  }
  const { sessions, active, changed } = notice
  const messages = [t('archiveDay.success', { workspaces, sessions })]
  if (active) messages.push(t('archiveDay.active', { sessions: active }))
  if (changed) messages.push(t('archiveDay.changed', { workspaces: changed }))
  return { text: messages.join(' '), tone: active || changed ? 'warning' as const : 'success' as const }
}

function ReceiptToast(props: Receipt & PropsLocale<'olumiWorkspace'> & PropsRenderFactories & { display: typeof display }) {
  return props.renderFactorySlot('workspace.toast.content', {
    ...props.display(props, props.t), holdMs: 6000, seq: props.seq, onDone: props.dismissToast,
  })
}

/** @param ctx - Registration owner; follows the overlay declaration across remounts. */
export function registerReceipts(ctx: Context): void {
  ctx.slots.inject('workspace.toast', function* () {
    for (const key of ['taskDayArchived', 'taskDayArchiveFailed'] as const) {
      yield ctx.slots.register({ name: 'workspace.toast', key, locale: 'olumiWorkspace', inject: () => ({ display }) }, ReceiptToast)
    }
  })
}
