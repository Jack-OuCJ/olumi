/** Task day actions use Host membership, independent of row ordering, visibility and loaded summaries. */
import { useCallback } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { InjectFace, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { TaskDayActions } from '../task-day-menu.ts'

/**
 * Keep confirmation and progress independent of the date row's lifetime.
 * @param props - Plugin-owned confirmation and actions.
 * @returns The confirmation until cancellation or batch settlement.
 */
export function TaskDayArchive({ useTaskDayRequest, archiveTaskDay, settleTaskDay, t }: InjectFace<TaskDayActions> & PropsLocale<'olumiWorkspace'>) {
  const request = useTaskDayRequest(value => value)
  const confirm = useCallback(() => { if (request) void archiveTaskDay(request) }, [archiveTaskDay, request])
  if (!request) return null
  const { pending } = request
  const sessions = request.workspaces.reduce((total, workspace) => total + workspace.sessionIds.length, 0)
  return (
    <Modal open onClose={settleTaskDay} closeLabel={t('close')} title={t('archiveDay.title')}
      description={t('archiveDay.scope', { day: request.day, workspaces: request.workspaces.length, sessions })}
      footer={<>
        <Button variant="outline" data-modal-autofocus disabled={pending} onClick={settleTaskDay}>{t('cancel')}</Button>
        <Button variant="primary" disabled={pending} onClick={confirm}>
          {pending ? <span role="status">{t('archiveDay.pending')}</span> : t('archiveDay.confirm')}
        </Button>
      </>}>
      {t('archiveDay.description')}
    </Modal>
  )
}
