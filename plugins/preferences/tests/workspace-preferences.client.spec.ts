/** Directory choices across page loads and independent browser windows. */
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { OpenInAppController } from '@deepseek-ai/dsh-client-ui-open-in-app/src/client/controller.ts'
import { WorkspacePreferences } from '../src/client/workspace-preferences.ts'

afterEach(() => { vi.unstubAllGlobals() })

function workspaceController() {
  const controller = new OpenInAppController()
  onTestFinished(controller.registerPreferences(new WorkspacePreferences()))
  return controller
}

function browserStorage(entries: [string, string][] = []) {
  const values = new Map(entries)
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  })
  return values
}

it('keeps unrelated workspace choices when two pages save from different snapshots', () => {
  const values = browserStorage()
  const left = workspaceController()
  const right = workspaceController()
  left.choose('cursor', '/one')
  right.choose('finder', '/two')
  expect(values.get('dsh.open-in-app.workspace:/one')).toBe('"cursor"')
  expect(values.get('dsh.open-in-app.workspace:/two')).toBe('"finder"')
  const restored = workspaceController()
  restored.apps.set(['finder', 'cursor'])
  expect(restored.currentApp('/one')).toBe('cursor')
  expect(restored.currentApp('/two')).toBe('finder')
})

it('restores each workspace opener independently across reloads and reads the legacy default', () => {
  const values = browserStorage([['dsh.open-in-app.choice', '"cursor"']])
  const first = workspaceController()
  first.apps.set(['finder', 'cursor', 'vscode'])
  expect(first.currentApp('/one/project')).toBe('cursor')
  first.choose('vscode', '/one/project')
  first.choose('finder', '/two/project')
  expect(values.get('dsh.open-in-app.choice')).toBe('"finder"')
  const restored = workspaceController()
  restored.apps.set(['finder', 'cursor', 'vscode'])
  expect(restored.currentApp('/one/project')).toBe('vscode')
  expect(restored.currentApp('/two/project')).toBe('finder')
  restored.apps.set(['cursor', 'finder'])
  expect(restored.currentApp('/one/project')).toBe('cursor')
  restored.apps.set(['finder', 'vscode'])
  expect(restored.currentApp('/one/project')).toBe('vscode')
})

it('rejects overlapping providers and ignores a stale removal after re-registration', () => {
  browserStorage([['dsh.open-in-app.workspace:/one', '"cursor"']])
  const controller = new OpenInAppController()
  controller.apps.set(['finder', 'cursor'])
  const provider = new WorkspacePreferences()
  const remove = controller.registerPreferences(provider)
  expect(() => controller.registerPreferences(new WorkspacePreferences())).toThrow(/already registered/)
  remove()
  expect(controller.currentApp('/one')).toBe('finder')
  onTestFinished(controller.registerPreferences(provider))
  remove()
  expect(controller.currentApp('/one')).toBe('cursor')
})
