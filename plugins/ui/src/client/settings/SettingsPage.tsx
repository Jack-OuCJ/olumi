/** Real and injected settings pages use the same slot component. */
import type { InjectFace, PropsLocale, PropsRenderSlots, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import { DEFAULT_PREFERENCES } from '../../preferences.ts'
import { Button, Feedback, Select, SettingsRow, StatusIndicator, Switch } from '../components/index.ts'
import { SettingsGroup, SettingsLayout } from '../layouts/index.ts'
import type { createEditor, Field } from './editor.ts'
import type { SettingsLocale } from './locales.ts'
import { FontPicker, FontSample } from './FontPicker.tsx'
import type { ObservableSnapshot } from '@deepseek-ai/dsh-client-store'
import type { Migration } from './migration/service.ts'
import { MigrationGroup } from './migration/MigrationGroup.tsx'
import { MIGRATION_VERSION } from './migration/service.ts'
import { MascotPreview } from '../mascot/MascotPreview.tsx'

interface ResidentRow {
  id: string
  label: string
  description: string
  group?: string
  render(): React.ReactNode
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    /** The host renders the basic fields when the presentation is absent or its wrapper crashes. */
    'olumi.settings.content': { kind: 'hoc'; scope: 'root'; owner: Pick<PropsRuntime<'settings.section'>, 'close' | 'navigation'> & {
      resident?: ResidentRow[]
    } }
  }
}

type Editor = ReturnType<typeof createEditor>
type Props = PropsRuntime<'settings.section'> & PropsLocale<SettingsLocale> & Partial<PropsRenderSlots<'olumi.settings.content'>> & InjectFace<{
  hooks: { preferences: Editor['source']; external: ObservableSnapshot<boolean> }
  migration: Migration | undefined
  setPaused: (value: boolean) => Promise<void>
  save: Editor['save']
  dock: boolean
  fonts: readonly string[] | undefined
}>

/**
 * @param props - Bound settings source and available platform features.
 * @returns The settings column in the host scroll container.
 */
export function SettingsPage({ t, usePreferences, save, dock, fonts, useExternal, migration, setPaused, close, renderSlot, navigation }: Props) {
  const { values, requests, saved } = usePreferences(value => value)
  const external = useExternal(value => value)
  function row(key: Exclude<Field, 'homeLayout'>) {
    const label = t(key)
    const state = requests[key]?.state
    const busy = state === 'saving'
    let control
    let sample
    if (key === 'themeEnabled' || key === 'homeStats' || key === 'dockBadge') {
      control = <Switch checked={values[key]} label={label} disabled={busy} onChange={value => { void save(key, value) }} />
    } else if (key === 'mascot' || key === 'motion') {
      const choices = key === 'mascot' ? ['off', 'claudegirl', 'knitgirl'] as const : ['system', 'off', 'full'] as const
      control = <Select label={label} busy={busy} value={values[key]}
        options={choices.map(value => ({ value, label: t(value) }))}
        onChange={next => {
          const selected = choices.find(value => value === next)
          if (selected) void save(key, selected)
        }} />
    } else {
      control = <FontPicker field={key} name={values[key]} fonts={fonts} t={t} busy={busy}
        onSave={name => { void save(key, name) }} />
      sample = <FontSample field={key} name={values[key]} fonts={fonts} t={t} />
    }
    return <SettingsRow label={label} description={t(`${key}Hint`)}>
      {control}
      <Button size="sm" data-settings-reset="" aria-label={t('resetField', { field: key === 'dockBadge' ? label : label.toLowerCase() })}
        disabled={busy || (state !== 'failed' && values[key] === DEFAULT_PREFERENCES[key])}
        onClick={() => { void save(key, DEFAULT_PREFERENCES[key]) }}>{t('reset')}</Button>
      {sample}
      {busy && <StatusIndicator state="ongoing" label={t('saving')} />}
      {state === 'failed' && <Feedback title={t('failed')} description={t('retryHint')}
        action={{ label: t('retry'), onClick: () => { void save(key, values[key]) } }} />}
    </SettingsRow>
  }
  const active = !external && !saved.presentationPaused
  const basic = <>
    <SettingsGroup title={t('fonts')}>{row('bodyFont')}{row('uiFont')}{row('codeFont')}</SettingsGroup>
    <SettingsGroup title={t('character')}>
      {row('mascot')}
      {active && <MascotPreview mascot={values.mascot} motion={values.motion} t={t} />}
      {row('motion')}
    </SettingsGroup>
  </>
  const recovery = migration && <MigrationGroup t={t} migration={migration} external={external} paused={saved.presentationPaused}
    setPaused={setPaused} version={saved.migrationVersion} />
  const theme = migration ? row('themeEnabled') : <SettingsGroup title={t('appearance')}>{row('themeEnabled')}</SettingsGroup>
  const home = <SettingsGroup title={t('home')}>{row('homeStats')}</SettingsGroup>
  const badge = dock && <SettingsGroup title={t('desktop')}>{row('dockBadge')}</SettingsGroup>
  if (navigation && migration && active && renderSlot) {
    const resident: ResidentRow[] = [
      { id: 'theme', label: t('themeEnabled'), description: t('themeEnabledHint'), render: () => theme },
      { id: 'home', group: t('home'), label: t('homeStats'), description: t('homeStatsHint'), render: () => row('homeStats') },
    ]
    if (dock) resident.push({ id: 'dock', group: t('desktop'), label: t('dockBadge'), description: t('dockBadgeHint'), render: () => row('dockBadge') })
    if (saved.migrationVersion >= MIGRATION_VERSION) resident.push({
      id: 'migration', label: t('migration'), description: [t('migrationSaved'), t('migrationBack'), t('migrationBackHint')].join(' '), render: () => recovery,
    })
    return <SettingsLayout key={saved.resetKey} title={t('title')}>
      {renderSlot('olumi.settings.content', { close, navigation, resident }, { children: <div ref={node => { if (node) navigation.unavailable() }}>
        {recovery}{theme}{basic}{home}{badge}
      </div> })}
    </SettingsLayout>
  }
  return <SettingsLayout key={saved.resetKey} title={t('title')}>
    {recovery}{theme}
    {migration && active && renderSlot ? renderSlot('olumi.settings.content', { close }, { children: basic }) : basic}
    {home}{badge}
  </SettingsLayout>
}
