// @vitest-environment jsdom
/** The real Models slot and Codex registration over scripted, owner-only Remote calls. */
import { ReadableStream } from 'node:stream/web'
import Schema from '@deepseek-ai/schemastery'
import type { AuthorizationFrame, SettingsNamespaceView } from '@deepseek-ai/dsh-api-remotes/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import * as settings from '@deepseek-ai/dsh-client-ui-settings/client'
import * as models from '@deepseek-ai/dsh-client-ui-settings-models/client'
import { en } from '@deepseek-ai/dsh-client-ui-settings-models/src/client/locales.ts'
import { syncedConfig, SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { act, fireEvent, screen, within } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as codex from '../src/client/index.ts'
import { codexCopy } from '../src/client/locales.ts'

const key = 'llm-pi-ai/openai-codex'

async function mount(options: { saved?: boolean; apiKeyEnv?: string; env?: string[]; enabled?: boolean } = {}) {
  const runtime = await SlotTestRuntime.create()
  const { ctx } = runtime
  onTestFinished(async () => { await runtime.dispose() })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  ctx.slots.installLocale(locale)
  const schema = Schema.object({ providers: Schema.dict(Schema.object({
    apiKeyEnv: Schema.string().role('credential-ref'),
    api: Schema.union(['openai-completions', 'openai-responses', 'anthropic-messages']),
    baseURL: Schema.string(),
    reasoning: Schema.union(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
    headers: Schema.dict(Schema.string()),
  })) })
  const profile = options.apiKeyEnv === undefined ? {} : { apiKeyEnv: options.apiKeyEnv }
  const value = { providers: options.saved ? { 'openai-codex': profile } : {} }
  const namespace = {
    ns: 'llm-pi-ai', schema: JSON.parse(JSON.stringify(schema.toJSON())) as SettingsNamespaceView['schema'], value, user: value,
    autoGenerate: true, applies: 'live', secrets: [], revision: 0,
  }
  const mutate = vi.fn()
  const set = vi.fn()
  const signOut = vi.fn(async () => ({ ok: true, value: undefined }))
  const describe = vi.fn(async () => ({ ok: true, value: { configured: signOut.mock.calls.length === 0, inFlight: false } }))
  const abort = vi.fn()
  const signIn = vi.fn((_key: string, signal: AbortSignal) => {
    const stream = new ReadableStream<AuthorizationFrame>({
      start(controller) {
        signal.addEventListener('abort', () => { abort(); controller.close() }, { once: true })
      },
    })
    return { [Symbol.asyncIterator]: () => stream.values(), send: vi.fn() }
  })
  runtime.remote.provideNamespaces({
    llm: {
      listProviders: async () => ({ ok: true, value: [] }),
      discoverModels: async () => ({ ok: true, value: [] }),
      listConfigurableProviders: async () => ({ ok: true, value: [{
        provider: 'openai-codex', displayName: 'Codex', settingsNs: 'llm-pi-ai', settingsPath: ['providers', 'openai-codex'],
        nativeAuth: { env: options.env ?? [], oauth: true }, defaultBaseURL: 'https://example.test', baseURLEnv: [],
      }] }),
    },
    settings: {
      describe: async () => ({ ok: true, value: { writable: true, hasDocument: false, namespaces: [namespace] } }),
      mutate,
    },
    credentials: { describe: async () => ({ ok: true, value: {} }), set },
    authorization: { describe, signOut, signIn },
    models: {},
  })
  await ctx.plugin(settings).await()
  const enable = async () => {
    const plugin = ctx.plugin(codex)
    await plugin.await()
    return plugin
  }
  if (options.enabled !== false) await enable()
  await runtime.root.declare({ 'settings.section': { kind: 'list', scope: 'root' } },
    ({ renderSlot }) => <>{renderSlot('settings.section', { close: vi.fn() })}</>)
  await ctx.plugin(models, syncedConfig({ credentialOnboarding: false })).await()
  runtime.renderRoot()
  await screen.findByRole('button', { name: en.add })
  return { enable, locale, describe, signOut, signIn, abort, mutate, set }
}

it('refreshes Codex authorization without saving or discarding the catalog draft', async () => {
  const { describe, signOut, mutate, set } = await mount()
  expect(describe).toHaveBeenCalledWith(key)
  fireEvent.click(screen.getByRole('button', { name: en.add }))
  const panel = within(screen.getByRole('tabpanel', { name: en.addCatalog }))
  expect(panel.queryByLabelText(en.keyInput)).toBeNull()
  fireEvent.click(panel.getByText(en.customized))
  fireEvent.change(panel.getByLabelText(en.baseUrl), { target: { value: 'https://draft.example.test' } })
  fireEvent.click(panel.getByRole('button', { name: codexCopy.en.codexSignOut }))
  expect(await panel.findByRole('button', { name: codexCopy.en.codexSignIn })).toBeTruthy()
  expect(signOut).toHaveBeenCalledWith('llm-pi-ai/openai-codex')
  expect(panel.getByLabelText<HTMLInputElement>(en.baseUrl).value).toBe('https://draft.example.test')
  expect(mutate).not.toHaveBeenCalled()
  expect(set).not.toHaveBeenCalled()
})

it('adds and removes the saved-row badge and cancels the live editor stream on unload', async () => {
  const { describe, enable, signIn, abort, locale } = await mount({ saved: true, enabled: false })
  expect(describe).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Edit Codex (openai-codex)' }))
  expect(screen.queryByRole('region', { name: codexCopy.en.codexSignInTitle })).toBeNull()
  const plugin = await act(enable)
  expect(await screen.findByRole('img', { name: en.accountSignedIn })).toBeTruthy()
  await act(async () => { await plugin.dispose() })
  expect(screen.queryByRole('img', { name: en.accountSignedIn })).toBeNull()
  expect(screen.queryByRole('region', { name: codexCopy.en.codexSignInTitle })).toBeNull()
  const active = await act(enable)
  act(() => { locale.setLocale('zh') })
  fireEvent.click(await screen.findByRole('button', { name: '退出登录' }))
  fireEvent.click(await screen.findByRole('button', { name: '使用 ChatGPT 登录' }))
  expect(signIn).toHaveBeenCalledWith(key, expect.anything())
  await act(async () => { await active.dispose() })
  expect(abort).toHaveBeenCalledOnce()
  expect(screen.queryByRole('region', { name: 'ChatGPT 登录' })).toBeNull()
  const reloaded = await act(enable)
  expect(await screen.findByRole('button', { name: '使用 ChatGPT 登录' })).toBeTruthy()
  expect(signIn).toHaveBeenCalledOnce()
  await act(async () => { await reloaded.dispose() })
  expect(screen.queryByRole('region', { name: 'ChatGPT 登录' })).toBeNull()
})

it.each([{ apiKeyEnv: 'CUSTOM_API_KEY' }, { env: ['NATIVE_API_KEY'] }])(
  'keeps API-key providers out of native sign-in: %o', async (credentials) => {
    const { describe } = await mount({ saved: true, ...credentials })
    fireEvent.click(screen.getByRole('button', { name: 'Edit Codex (openai-codex)' }))
    expect(screen.getByLabelText(en.keyInput)).toBeTruthy()
    expect(screen.queryByRole('region', { name: codexCopy.en.codexSignInTitle })).toBeNull()
    expect(describe).not.toHaveBeenCalled()
  },
)
