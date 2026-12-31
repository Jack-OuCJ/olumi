/** The Host list is the only data source. A missing projection is not zero usage. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type { InjectFace, PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-token-meter/client'
import { DEFAULT_PREFERENCES } from '../../preferences.ts'
import { Button, Feedback } from '../components/index.ts'
import type { createEditor } from '../settings/editor.ts'
import css from './Home.module.css'

/** Localized captions for the home footer. */
export const messages = {
  en: {
    title: 'Session usage', tokens: 'Total: {tokens} tokens · {known} of {count} sessions', sessions: 'Sessions: {count}',
    recent: 'Last updated in the past {days} days: {count}',
    classic: 'Switch to classic', workbench: 'Switch to workbench', failed: 'Could not save layout', retry: 'Retry',
    reset: 'Restore default layout',
  },
  zh: {
    title: '会话用量', tokens: '累计 {tokens} Token · 已统计 {known}/{count} 个会话', sessions: '{count} 个会话',
    recent: '近 {days} 天更新的会话：{count} 个（按最后更新时间）',
    classic: '切换到经典', workbench: '恢复默认工作台', failed: '布局保存失败', retry: '重试', reset: '恢复默认布局',
  },
}

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    'olumi.home': keyof typeof messages.en
  }
}

type Editor = ReturnType<typeof createEditor>
type Props = PropsRuntime<'conversation.hero.footer'> & PropsLocale<'olumi.home'> & InjectFace<{
  hooks: { catalog: Context['sessions']['list']; preferences: Editor['source'] }
  save: Editor['save']
}>

const days = 28

function dayLabel(timestamp: number) {
  const date = new Date(timestamp)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/**
 * @param props - Authorized session summaries and localized captions.
 * @returns No content until there are non-blank sessions.
 */
export function Home({ useCatalog, usePreferences, save, t }: Props) {
  const list = useCatalog(state => state)
  const layout = usePreferences(state => state.values.homeLayout)
  const request = usePreferences(state => state.requests.homeLayout?.state)
  if (list.phase !== 'ready') return null
  let count = 0
  let known = 0
  let tokens = 0
  const today = new Date(Date.now())
  const updates = new Map<number, number>()
  for (let i = days - 1; i >= 0; i--) {
    const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i)
    updates.set(day.getTime(), 0)
  }
  let recent = 0
  for (const id of list.ids) {
    const row = list.byId[id]
    if (!row || row.blank) continue
    count++
    const day = new Date(row.updatedAt).setHours(0, 0, 0, 0)
    const previous = updates.get(day)
    if (previous !== undefined) {
      updates.set(day, previous + 1)
      recent++
    }
    const usage = row.projectionValues?.tokenUsage
    if (!usage) continue
    known++
    tokens += usage.uncachedInputTokens + usage.cacheReadTokens + usage.cacheWriteTokens + usage.outputTokens
  }
  if (!count) return null
  const peak = Math.max(1, ...updates.values())
  const cells = Array.from(updates, ([day, value]) => ({ day, label: `${dayLabel(day)}: ${value}`, value }))
  const caption = t('recent', { days, count: recent })
  const next = layout === 'classic' ? 'workbench' : 'classic'
  const heat = <div className={css.heat} role="img" aria-label={[caption, ...cells.map(cell => cell.label)].join(', ')}>
    {cells.map(({ day, label, value }) => <span key={day} title={label} data-empty={value === 0}
      style={value ? { opacity: 0.4 + 0.6 * value / peak } : undefined} />)}
  </div>
  return <section className={css.panel} aria-label={t('title')} data-layout={layout}>
    <strong>{known ? t('tokens', { tokens, known, count }) : t('sessions', { count })}</strong>
    {layout === 'classic' ? <details><summary>{caption}</summary>{heat}</details> : <span>{caption}</span>}
    <Button size="sm" title={next === DEFAULT_PREFERENCES.homeLayout ? t('reset') : undefined}
      disabled={request === 'saving'} onClick={() => { void save('homeLayout', next) }}>{t(next)}</Button>
    {layout === 'workbench' && heat}
    {request === 'failed' && <Feedback title={t('failed')}
      action={{ label: t('retry'), onClick: () => { void save('homeLayout', layout) } }} />}
  </section>
}
