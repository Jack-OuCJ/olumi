// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { EnvironmentId, WorkspaceId } from '@deepseek-ai/dsh-api-workspace-controller/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { SlotTestRuntime, usePinnedBrowserLanguages } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import * as ui from '@deepseek-ai/dsh-client-olumi-ui/client'
import { registerComposer } from '../src/client/composer/index.ts'

const items = [
  { workspaceId: 'alpha' as WorkspaceId, title: 'Alpha', path: '/project' },
  { workspaceId: 'beta' as WorkspaceId, title: 'Beta', path: '/project' },
] as const

usePinnedBrowserLanguages('en')
afterEach(cleanup)

it('selects a workspace by identity even when two environments share a directory', async () => {
  expect(ui).toHaveProperty('ComposerDirectory')
  const pick = vi.fn()
  render(<ui.ComposerDirectory label="Working directory" items={items} selectedId={items[0].workspaceId} onPick={pick} />)
  const trigger = screen.getByRole('button', { name: 'Working directory: /project' })
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.click(screen.getByRole('menuitem', { name: /Alpha/ }))
  await Promise.resolve() // Menu returns focus after the closing commit.
  expect(document.activeElement).toBe(trigger)
  expect(pick).not.toHaveBeenCalled()
  fireEvent.click(trigger)
  fireEvent.click(screen.getByRole('menuitem', { name: /Beta/ }))
  expect(pick.mock.calls).toEqual([['beta']])
  expect(screen.queryByRole('menu')).toBeNull()
  await Promise.resolve()
  expect(document.activeElement).toBe(trigger)
})

it('shows only the directory name and exposes the full path on focus and in the menu', () => {
  const path = '/srv/very-long-checkout/project/'
  render(<ui.ComposerDirectory label="Working directory" items={[{ ...items[0], path }]}
    selectedId={items[0].workspaceId} onPick={vi.fn()} />)
  const trigger = screen.getByRole('button', { name: `Working directory: ${path}` })
  expect(trigger.textContent).toBe('project')
  fireEvent.focus(trigger)
  expect(screen.getByRole('tooltip', { hidden: true }).textContent).toBe(path)
  fireEvent.click(trigger)
  expect(screen.queryByRole('tooltip', { hidden: true })).toBeNull()
  expect(screen.getByRole('menuitem', { name: /Alpha/ }).textContent).toContain(path)
})

async function setup() {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  const id = 'session' as SessionId
  await runtime.sessions.add({ id, snapshot: { blank: true } })
  const session = runtime.sessions.retain(id, { source: 'mainView' })
  onTestFinished(() => { session.release() })
  const stamp = '2026-01-01T00:00:00Z'
  await runtime.workspaces.update((draft) => {
    draft.items = items.map(item => ({
      ...item, sessionIds: item === items[0] ? [id] : [], defaultEnvironmentId: `env-${item.title}` as EnvironmentId,
      createdAt: stamp, updatedAt: stamp,
    }))
  })
  await runtime.declare({
    'conversation.hero.options': { kind: 'list', scope: 'session' },
    'conversation.hero.workspace.mark': { kind: 'list', scope: 'session', inline: true },
  })
  const feature = await runtime.mount((ctx) => { registerComposer(ctx) })
  const onPick = vi.fn()
  const workspace = { selectedId: items[0].workspaceId, onPick }
  return { runtime, feature, onPick, workspace, session, id }
}

it('distinguishes an unresolved execution host from local and remote environments', async () => {
  const { runtime, session, id, feature } = await setup()
  runtime.renderSlot('conversation.hero.workspace.mark', {}, { session })
  expect(screen.queryByText('Local environment')).toBeNull()
  await runtime.sessions.setProjection(id, 'workingDirectoryHost', null)
  expect(screen.getByText('Local environment')).toBeTruthy()
  await runtime.sessions.setProjection(id, 'workingDirectoryHost', { id: 'build', cwd: '/srv/checkout' })
  expect(screen.queryByText('Local environment')).toBeNull()
  expect(screen.getByText('build')).toBeTruthy()
  await feature.dispose()
  expect(screen.queryByText('build')).toBeNull()
})

it('uses the current remote directory only for its own workspace and releases the picker with its slot', async () => {
  const { runtime, feature, onPick, workspace, session, id } = await setup()
  await runtime.sessions.setProjection(id, 'workingDirectoryHost', { id: 'build', cwd: '/srv/checkout' })
  const view = runtime.renderSlot('conversation.hero.options', { workspace }, { session })
  fireEvent.click(screen.getByRole('button', { name: /build.*\/srv\/checkout/ }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Beta/ }))
  expect(onPick.mock.calls).toEqual([['beta']])
  view.update({ workspace: { ...workspace, selectedId: items[1].workspaceId } })
  fireEvent.click(screen.getByRole('button', { name: 'Working directory: /project' }))
  await feature.dispose()
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
  expect(runtime.workspaces.calls).toEqual([])
})

it('shares the directory control with an isolated occupant without leaking the default home or forwarding picks', async () => {
  const { runtime, workspace, session, onPick } = await setup()
  await runtime.workspaces.update((draft) => {
    Object.assign(draft.items[0]!, { title: 'default-workspace', path: '/Users/private/default-workspace' })
  })
  runtime.renderSlot('conversation.hero.options', { workspace }, { session })
  const name = 'Working directory: Default directory'
  expect(screen.getByRole('button', { name }).title).toBe('Default directory')
  const localPick = vi.fn()
  const release = runtime.ctx.slots.register({ name: 'olumi.composer.directory' }, ({ label, items, selectedId }) =>
    <ui.ComposerDirectory label={label} items={items} selectedId={selectedId} onPick={localPick} />)
  await runtime.flush()
  fireEvent.click(screen.getByRole('button', { name }))
  expect(document.body.innerHTML).not.toContain('/Users/private')
  fireEvent.click(screen.getByRole('menuitem', { name: /Beta/ }))
  expect(localPick.mock.calls).toEqual([['beta']])
  expect(onPick).not.toHaveBeenCalled()
  release()
  await runtime.flush()
  fireEvent.click(screen.getByRole('button', { name }))
  fireEvent.click(screen.getByRole('menuitem', { name: /Beta/ }))
  expect(onPick.mock.calls).toEqual([['beta']])
})
