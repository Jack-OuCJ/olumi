/** Samples always end in the host stack, never the previously applied olumi override. */
import type { PropsLocale } from '@deepseek-ai/dsh-client-ui-slots/client'
import { useState } from 'react'
import { DEFAULT_PREFERENCES, FONT_MAX_LENGTH, FONT_PATTERN } from '../../preferences.ts'
import { Button, Combobox, Dialog, Feedback, Switch } from '../components/index.ts'
import type { SettingsLocale } from './locales.ts'
import css from './fonts.module.css'

type FontProps = PropsLocale<SettingsLocale> & {
  field: 'bodyFont' | 'uiFont' | 'codeFont'
  name: string
  fonts: readonly string[] | undefined
}

type PickerProps = FontProps & { busy: boolean; onSave: (name: string) => void }
type LocalFonts = Window & { queryLocalFonts?: () => Promise<readonly { family: string }[]> }

function validFamily(name: string) {
  return name.length <= FONT_MAX_LENGTH && FONT_PATTERN.test(name)
}

/**
 * @param props - Selected family and optional fixed local availability.
 * @returns A local-only font sample with a host fallback.
 */
export function FontSample({ t, field, name, fonts }: FontProps) {
  const kind = field === 'codeFont' ? 'code' : 'text'
  const fallback = `var(--dsh-font-family-${kind}, var(--dsh-font-family-${kind}-default)), var(--dsh-font-family-${kind}-default)`
  const available = name && validFamily(name) && (!fonts || fonts.some(font => font.toLowerCase() === name.toLowerCase()))
  const fontFamily = available ? `"${name}", ${fallback}` : fallback
  return <span className={css.sample} style={{ fontFamily }}>{t(`${field}Sample`)}</span>
}

/**
 * @param props - Current value and the owning row's save command.
 * @returns A stable opener and a draft scoped to the open dialog.
 */
export function FontPicker(props: PickerProps) {
  const { field, name, t, busy } = props
  const [open, setOpen] = useState(false)
  const label = t(field)
  const current = name || t('hostFont')
  return <>
    <Button variant="outline" aria-haspopup="dialog" aria-label={`${label}: ${current}`} title={current}
      aria-disabled={busy} onClick={() => { if (!busy) setOpen(true) }}>
      <span className={css.name}>{current}</span>
    </Button>
    {open && <FontDialog {...props} close={() => { setOpen(false) }} />}
  </>
}

function FontDialog({ field, name, fonts, t, busy, onSave, close }: PickerProps & { close: () => void }) {
  const [draft, setDraft] = useState(name)
  const [manual, setManual] = useState(false)
  const [local, setLocal] = useState<readonly string[] | 'loading' | 'denied' | null>(null)
  const host = window as LocalFonts
  const valid = validFamily(draft)
  const families = typeof local === 'string' ? [] : local ?? []
  const choices = new Set(['', DEFAULT_PREFERENCES.codeFont, name, ...(fonts ?? families)])

  async function load() {
    if (!host.queryLocalFonts || local === 'loading') return
    setLocal('loading')
    try {
      const list = fonts ?? (await host.queryLocalFonts()).map(font => font.family)
      setLocal(list.length ? list : 'denied')
    } catch {
      setLocal('denied')
    }
  }

  return <Dialog open title={t(field)} onClose={close} actions={<>
    <Button onClick={close}>{t('cancel')}</Button>
    <Button variant="primary" disabled={busy || !valid || draft === name}
      onClick={() => { close(); onSave(draft) }}>{t('save')}</Button>
  </>}>
    <div className={css.picker}>
      <Combobox label={t(field)} emptyLabel={t('noFonts')} value={draft} onChange={setDraft}
        allowCustom={manual} error={valid ? undefined : t('invalidFont', { limit: FONT_MAX_LENGTH })}
        options={[...choices].filter(validFamily).map(value => ({ value, label: value || t('hostFont') }))} />
      <FontSample t={t} field={field} name={draft} fonts={fonts} />
      {host.queryLocalFonts && <Button variant="outline" size="sm" disabled={local === 'loading'}
        onClick={() => { void load() }}>{local === 'loading' ? t('loadingFonts') : t('loadFonts')}</Button>}
      {local === 'denied' && <Feedback title={t('denied')} />}
      {families.length > 0 && <span className={css.hint} role="status">{t('loaded')}</span>}
      <label className={css.manual}>
        <Switch label={t('manual')} checked={manual} onChange={setManual} />{t('manual')}
      </label>
      {manual && <span className={css.hint}>{t('manualHint')}</span>}
    </div>
  </Dialog>
}
