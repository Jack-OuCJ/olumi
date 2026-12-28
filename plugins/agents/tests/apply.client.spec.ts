// @vitest-environment jsdom
/** Exercise the registered editor through the Plugins page, including live removal. */

import { act, fireEvent } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import z from '@deepseek-ai/schemastery'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import * as settings from '@deepseek-ai/dsh-client-ui-settings/client'
import * as subagent from '@deepseek-ai/dsh-client-ui-settings-subagent/client'
import * as agents from '../src/client/index.ts'

it('unloads role fields and validation without dropping the model draft or overwriting saved roles', async () => {
  const runtime = await SlotTestRuntime.create()
  try {
    const locale = new LocaleRuntime(runtime.ctx)
    locale.setLocale('en')
    for (const id of ['ja', 'es', 'fr', 'de', 'ru', 'pt']) locale.addLanguage({ id, label: id, fallback: 'en' })
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    const ns = 'subagent-model-selection-settings'
    const route = { provider: 'alpha', model: 'fast' }
    const roles = [{ id: 'review', enabled: true, permission: 'read-only', description: 'Review', instructions: 'Read the diff.' }]
    const saved = { enabled: false, allowedModels: [route], roles }
    const entry = {
      ns, value: saved, user: saved, revision: 7, applies: 'live', secrets: [],
      schema: z.object({ enabled: z.boolean(), allowedModels: z.array(z.any()), roles: z.array(z.any()) }).toJSON(),
    }
    const mutate = vi.fn().mockResolvedValue({ ok: true, value: { ...entry, revision: 8, value: { ...saved, enabled: true } } })
    runtime.remote.provideNamespaces({
      models: { catalog: async () => ({ ok: true, value: { groups: [], failures: [] } }) },
      settings: {
        describe: async () => ({ ok: true, value: { writable: true, hasDocument: true, namespaces: [entry] } }),
        mutate,
      },
    })
    await runtime.mount(settings)
    await runtime.mount(subagent)
    const plugin = await runtime.mount(agents)
    await runtime.declare({ 'plugins.item': { kind: 'list', scope: 'root' } })
    const { view } = runtime.renderSlot('plugins.item', { view: 'page' }, { only: 'subagent' })
    const translate = locale.bind('olumi.agents')
    for (const [id, title] of Object.entries({
      zh: '自定义角色', ja: 'カスタムロール', es: 'Roles personalizados', fr: 'Rôles personnalisés',
      de: 'Benutzerdefinierte Rollen', ru: 'Пользовательские роли', pt: 'Funções personalizadas', en: 'Custom roles',
    })) {
      act(() => { locale.setLocale(id) })
      expect(view.getByRole('region', { name: title })).toBeTruthy()
    }
    const toggle = view.getByRole('switch', { name: 'Allow agents to choose models for Subagents' })
    fireEvent.click(toggle)
    fireEvent.click(view.getByRole('button', { name: 'Add role' }))
    expect(view.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true)
    await plugin.dispose()
    expect(translate('subagentRolesTitle')).toBe('subagentRolesTitle')
    expect(view.queryByRole('button', { name: 'Add role' })).toBeNull()
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(mutate).not.toHaveBeenCalled()
    const save = view.getByRole('button', { name: 'Save' })
    expect(save).toHaveProperty('disabled', false)
    await act(async () => { fireEvent.click(save) })
    expect(mutate).toHaveBeenCalledExactlyOnceWith(ns, [
      { op: 'set', path: ['enabled'], value: true },
      { op: 'set', path: ['allowedModels'], value: [route] },
    ], 7)
    await runtime.mount(agents)
    expect(view.getAllByRole('region', { name: 'Custom roles' })).toHaveLength(1)
    expect(view.queryByRole('textbox', { name: 'Role ID' })).toBeNull()
    fireEvent.click(view.getByRole('button', { name: 'review' }))
    expect(view.getByRole('button', { name: 'Permissions Read-only' })).toBeTruthy()
    expect(view.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true)
  } finally {
    await runtime.dispose()
  }
})
