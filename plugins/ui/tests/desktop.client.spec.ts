import { Context } from '@deepseek-ai/cordis'
import { SyncedConfigEntry } from '@deepseek-ai/dsh-client-modules/src/client/synced-config.ts'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { PreferenceConfig } from '../src/client/settings/preferences.ts'
import * as ui from '@deepseek-ai/dsh-client-olumi-ui/client'

afterEach(() => vi.unstubAllGlobals())

function shell() {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const listeners = new Set<() => void>()
  const subscribe = vi.fn((fn: () => void) => {
    listeners.add(fn)
    return () => { listeners.delete(fn) }
  })
  let unread = true
  const readingReady = { subscribe, getSnapshot: () => true }
  const sessionStatus = { subscribe, readingReady, getSnapshot: () => new Map([['one', { completionUnread: unread }]]) }
  const attachDock = vi.fn(() => () => {})
  const services: Record<string, object> = {
    workspaceBrowser: { attachDock }, uiSession: { sessionStatus }, 'uiSession:sessionStatus': sessionStatus,
    sessions: { list: { subscribe, getSnapshot: () => ({ phase: 'ready', byId: { one: {} } }) } },
    workspaces: { list: { subscribe, getSnapshot: () => ({ phase: 'ready', archivedSessionIds: [] }) } },
  }
  for (const [key, value] of Object.entries(services)) ctx.provide(key, value)
  const entry = new SyncedConfigEntry({ dockBadge: false })
  return {
    start: () => ctx.plugin(ui, entry.activate() as PreferenceConfig).await(), attachDock, subscribe,
    setUnread(value: boolean) { unread = value; for (const listener of listeners) listener() },
    update: (dockBadge: boolean, themeEnabled: boolean) => entry.update({ dockBadge, themeEnabled }),
  }
}

it('starts disabled, never recounts for theme changes, and reads the latest snapshot after re-enabling', async () => {
  const publish = vi.fn()
  vi.stubGlobal('dshDesktop', { setDockUnreadCount: publish })
  const desktop = shell()
  await desktop.start()
  expect(desktop.subscribe).not.toHaveBeenCalled()
  desktop.update(true, true)
  await vi.waitFor(() => expect(publish.mock.calls).toEqual([[1]]))
  desktop.update(true, false)
  desktop.update(false, false)
  await vi.waitFor(() => expect(publish.mock.calls).toEqual([[1], [0]]))
  desktop.setUnread(false)
  desktop.update(true, false)
  await vi.waitFor(() => expect(publish.mock.calls).toEqual([[1], [0], [0]]))
  desktop.setUnread(true)
  expect(publish.mock.calls).toEqual([[1], [0], [0], [1]])
  expect(desktop.attachDock).toHaveBeenCalledTimes(2)
  expect(desktop.subscribe).toHaveBeenCalledTimes(8)
})

it('never attaches a Dock publisher in Web, including when a synced profile enables it', async () => {
  const web = shell()
  await web.start()
  web.update(true, true)
  expect(web.attachDock).not.toHaveBeenCalled()
  expect(web.subscribe).not.toHaveBeenCalled()
})
