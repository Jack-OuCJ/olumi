/** Preview and manual cutover controls for the live settings section. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import { Button, Dialog, Feedback, SettingsRow, StatusIndicator } from '../../components/index.ts'
import { SettingsGroup } from '../../layouts/index.ts'
import type { SettingsLocale } from '../locales.ts'
import { MIGRATION_VERSION, type Migration } from './service.ts'
import css from './migration.module.css'

type Locale = PropsLocale<SettingsLocale>
type Props = Locale & {
  migration: Migration
  version: number
  external: boolean
  paused: boolean
  setPaused(value: boolean): Promise<void>
}
type Plan = NonNullable<Awaited<ReturnType<Migration['preview']>>>

function valueText(t: Locale['t'], { field, value }: Plan['rows'][number]) {
  if (typeof value === 'boolean') return t(value ? 'migrationOn' : 'off')
  if (field === 'bodyFont' || field === 'uiFont' || field === 'codeFont') return value || t('hostFont')
  if (value === 'classic' || value === 'workbench' || value === 'system' || value === 'full' || value === 'claudegirl' || value === 'knitgirl') return t(value)
  return t('off')
}

const labels = {
  kept: 'migrationKept', default: 'migrationDefault', imported: 'migrationImported', unsupported: 'migrationUnsupported',
} as const

function ImportRow({ t, migration }: Pick<Props, 't' | 'migration'>) {
  const [state, setState] = useState<'idle' | 'reading' | 'readError' | 'ready' | 'saving' | 'failed' | 'changed' | 'saved'>('idle')
  const [plan, setPlan] = useState<Plan>()
  const [read, setRead] = useState<AbortController>()
  const saving = state === 'saving'
  async function preview() {
    const controller = new AbortController()
    setRead(controller)
    setState('reading')
    try {
      const result = await migration.preview(controller.signal)
      if (controller.signal.aborted) return
      setPlan(result ?? undefined)
      setState(result ? 'ready' : 'saved')
    } catch {
      if (!controller.signal.aborted) setState('readError')
    }
  }
  function cancel() {
    if (saving) return
    read?.abort()
    setPlan(undefined)
    setState('idle')
  }
  async function confirm() {
    if (!plan || saving) return
    setState('saving')
    try {
      setState(await plan.confirm())
    } catch {
      setState('failed')
    }
  }
  if (state === 'saved') return <PendingRow t={t} />
  return <>
    <SettingsRow label={t('migrationActive')} description={t('migrationHint')}>
      <Button variant="outline" aria-haspopup="dialog" onClick={() => { void preview() }}>{t('migrationPreview')}</Button>
    </SettingsRow>
    {state !== 'idle' && <Dialog wide open title={t('migrationPreview')} onClose={cancel} actions={<>
      <Button data-modal-autofocus disabled={saving} onClick={cancel}>{t('cancel')}</Button>
      {state === 'ready' && <Button variant="primary" onClick={() => { void confirm() }}>{t('migrationConfirm')}</Button>}
      {saving && <StatusIndicator state="ongoing" label={t('saving')} />}
    </>}>
      <div className={css.preview}>
        {state === 'reading' && <StatusIndicator state="ongoing" label={t('migrationReading')} />}
        {state === 'readError' && <Feedback title={t('migrationReadError')} description={t('migrationReadHint')}
          action={{ label: t('retry'), onClick: () => { void preview() } }} />}
        {state === 'changed' && <Feedback title={t('migrationChanged')}
          action={{ label: t('migrationPreview'), onClick: () => { void preview() } }} />}
        {state === 'failed' && plan && <Feedback title={t('migrationImportError')}
          description={plan.rows.filter(row => row.source === 'imported' || row.source === 'unsupported')
            .map(row => t(row.field)).join(' · ') || t('migration')}
          action={{ label: t('retry'), onClick: () => { void confirm() } }} />}
        {plan && state !== 'reading' && state !== 'readError' && <>
          {plan.rows.map(row => <SettingsRow key={row.field} label={t(row.field)} description={t(labels[row.source])}>
            <span>{valueText(t, row)}</span>
          </SettingsRow>)}
          {plan.advanced.length > 0 && <details>
            <summary>{t('migrationAdvanced', { count: plan.advanced.length })}</summary>
            {plan.advanced.map(([key, value]) => <SettingsRow key={key} label={key}>
              <span>{typeof value === 'boolean' ? t(value ? 'migrationOn' : 'off') : Array.isArray(value) ? value.join(' · ') : value}</span>
            </SettingsRow>)}
          </details>}
          {plan.hasExcludedOverrides && <span>{t('migrationExcluded')}</span>}
          <span>{t('migrationNote')}</span>
        </>}
      </div>
    </Dialog>}
  </>
}

function PendingRow({ t }: Locale) {
  return <SettingsRow label={t('migrationPending')}><span role="status">{t('migrationDisable')}</span></SettingsRow>
}

function RollbackRow({ t, paused, external, setPaused }: Pick<Props, 't' | 'paused' | 'external' | 'setPaused'>) {
  const [state, setState] = useState<'idle' | 'saving' | 'failed'>('idle')
  const saving = state === 'saving'
  async function toggle() {
    if (saving) return
    setState('saving')
    try {
      await setPaused(!paused)
      // Wait for the confirmed preference to replace the row before offering the opposite action.
    } catch {
      setState('failed')
    }
  }
  const label = external ? 'migrationActive' : paused ? 'migrationPaused' : 'migrationSaved'
  const hint = external ? 'migrationRestored' : paused ? 'migrationEnable' : 'migrationBackHint'
  const action = external ? 'migrationUndo' : paused ? 'migrationResume' : 'migrationBack'
  return <SettingsRow label={t(label)} description={t(hint)}>
    <Button variant="outline" disabled={saving} onClick={() => { void toggle() }}>{t(action)}</Button>
    {saving && <StatusIndicator state="ongoing" label={t('saving')} />}
    {state === 'failed' && <Feedback title={t('failed')} description={t('retryHint')}
      action={{ label: t('retry'), onClick: () => { void toggle() } }} />}
  </SettingsRow>
}

/**
 * @param props - Current conflict state, the committed version and the user-controlled pause action.
 * @returns An optional task group; never changes or removes the external plugin.
 */
export function MigrationGroup({ t, migration, version, external, paused, setPaused }: Props) {
  if (!external && !paused && version < MIGRATION_VERSION) return null
  return <SettingsGroup title={t('migration')}>
    {paused || !external
      ? <RollbackRow key={String(paused)} t={t} paused={paused} external={external} setPaused={setPaused} />
      : version >= MIGRATION_VERSION ? <PendingRow t={t} /> : <ImportRow t={t} migration={migration} />}
  </SettingsGroup>
}
