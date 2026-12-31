// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { DEFAULT_PREFERENCES } from '../src/preferences.ts'
import { dictionaries } from '../src/client/settings/locales.ts'
import { MigrationGroup } from '../src/client/settings/migration/MigrationGroup.tsx'
import { createMigration } from '../src/client/settings/migration/service.ts'

afterEach(cleanup)

function page() {
  const save = vi.fn(async () => {})
  const setPaused = vi.fn(async (_value: boolean) => {})
  const forms = {
    get: () => ({ getSnapshot: () => ({ status: 'ready' as const, value: { mascot: 'pack', homeLayout: 'off' }, revision: 5 }) }),
    describe: () => ({ ensure: async () => {}, getSnapshot: () => ({ error: null }) }),
  }
  const fetch = vi.fn(async () => Response.json({ ok: true, value: { sidebarHidden: ['old'], brandingPresetOverride: 'old-art' } }))
  const migration = createMigration({ get: () => forms }, {
    save, readExplicit: () => ({ revision: 8, values: { codeFont: 'Custom Mono' } }), getSnapshot: () => DEFAULT_PREFERENCES,
  }, fetch)
  const text: Record<string, string> = dictionaries.zh
  const t = (key: string) => text[key] ?? key
  const group = (external: boolean, paused = false, version = 0) =>
    <MigrationGroup t={t} migration={migration} external={external} paused={paused} setPaused={setPaused} version={version} />
  const { rerender } = render(group(false))
  return { save, fetch, setPaused, show: (...args: Parameters<typeof group>) => rerender(group(...args)) }
}

it('only reads on demand, cancels without writing and retries the approved import before asking to disable the plugin', async () => {
  const { show, save, fetch, setPaused } = page()
  expect(screen.queryByRole('heading')).toBeNull()
  show(true)
  expect(fetch).not.toHaveBeenCalled()
  const open = () => fireEvent.click(screen.getByRole('button', { name: '预览迁移' }))
  open()
  const dialog = within(await screen.findByRole('dialog'))
  expect(await dialog.findByText('Custom Mono')).toBeTruthy()
  expect(dialog.getByText('原角色不受支持，将关闭显示。')).toBeTruthy()
  expect(dialog.getByText(/不导入自定义品牌/)).toBeTruthy()
  expect(dialog.getByText(/old/)).toBeTruthy()
  fireEvent.click(dialog.getByRole('button', { name: '取消' }))
  expect(save).not.toHaveBeenCalled()
  save.mockRejectedValueOnce(new Error('unavailable'))
  open()
  fireEvent.click(await screen.findByRole('button', { name: '确认迁移' }))
  expect((await screen.findByRole('alert')).textContent).toContain('迁移失败')
  expect(screen.getByText('Custom Mono')).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
  expect(save.mock.calls).toEqual(Array(2).fill([{ mascot: 'off', homeLayout: 'off', homeStats: false, sidebarHidden: ['old'], migrationVersion: 1 }, 8]))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText(/插件页停用 Claude Style/).textContent).toContain('重启')
  expect(setPaused).not.toHaveBeenCalled()
})

it('discards late overlay reads after cancellation and allows retry after an unavailable overlay', async () => {
  const { show, save, fetch } = page()
  show(true)
  const slow = Promise.withResolvers<Response>()
  fetch.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(Response.json({ ok: false }, { status: 503 }))
  const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }))
  await act(async () => { click('预览迁移') })
  click('取消')
  await act(async () => { click('预览迁移') })
  expect(screen.getByRole('alert').textContent).toContain('无法读取主题偏好')
  await act(async () => { slow.resolve(Response.json({ ok: true, value: {} })) })
  expect(screen.queryByRole('button', { name: '确认迁移' })).toBeNull()
  await act(async () => { click('重试') })
  expect(screen.getByRole('button', { name: '确认迁移' })).toBeTruthy()
  expect(save).not.toHaveBeenCalled()
})

it('waits for a successful pause before directing rollback and never treats an external theme as stopped', async () => {
  const { show, save, fetch, setPaused } = page()
  show(false, false, 1)
  const pause = screen.getByRole('button', { name: '暂停内置展示' })
  setPaused.mockRejectedValueOnce(new Error('read only'))
  fireEvent.click(pause)
  expect((await screen.findByRole('alert')).textContent).toContain('保存失败')
  const pending = Promise.withResolvers<void>()
  setPaused.mockReturnValueOnce(pending.promise)
  fireEvent.click(screen.getByRole('button', { name: '重试' }))
  fireEvent.click(pause)
  expect(setPaused.mock.calls).toEqual([[true], [true]])
  expect(screen.queryByText(/^请在插件页启用/)).toBeNull()
  await act(async () => { pending.resolve() })
  show(false, true, 1)
  expect(screen.getByText(/^请在插件页启用/)).toBeTruthy()
  show(true, true, 1)
  expect(screen.getByText('Claude Style 正在运行')).toBeTruthy()
  expect(screen.queryByText(/^请在插件页启用/)).toBeNull()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '取消回退' })) })
  expect(setPaused).toHaveBeenLastCalledWith(false)
  show(true, false, 1)
  expect(screen.getByText(/待停用 Claude Style/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: '预览迁移' })).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  expect(save).not.toHaveBeenCalled()
})
