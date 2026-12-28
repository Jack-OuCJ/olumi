import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type ExecHostRegistry from '@deepseek-ai/dsh-exec-host'
import { ExecHostError, type ExecHostContext, type ExecHostHandle } from '@deepseek-ai/dsh-exec-host'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import { buildGlobCommand, buildGrepCommand } from '@deepseek-ai/dsh-tool-fs-search'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import { executeDefinitionFixture } from '@deepseek-ai/dsh-tool-testkit'
import ToolRuntime, { type ToolHostId } from '@deepseek-ai/dsh-tools'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as Search from '../src/index.ts'

const remoteRoot = '/srv/remote project'
const defaultRoot = '/srv/default'
const binary = '/opt/remote/bin/rg'
const glob = { pattern: 'work/*/*/TICKET.md' }
const grep = { pattern: 'remote only', include: '**/*.ts' }

async function fixture() {
  const local = await mkdtemp(join(tmpdir(), 'olumi-local-'))
  onTestFinished(() => rm(local, { recursive: true, force: true }))
  await writeFile(join(local, '.dshignore'), 'work/\n*.ts\nlocal-only-marker/\n')
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const forbidden = vi.fn((): never => { throw new Error('Unexpected local execution') })
  class NoLocalExecution extends SubprocessRuntime {
    override readonly supportsLocalExecutionEnv = true
    resolveExecutable = forbidden
    terminalEnvironment = forbidden
    spawn = forbidden
    spawnTerminal = forbidden
  }
  provideWorkingDirectoryFixture(ctx, local)
  await ctx.plugin(PersistedSessionDataService)
  await ctx.plugin(SessionProjectionRegistry)
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(NativeToolRegistry)
  await ctx.plugin(NoLocalExecution)

  const requests = vi.fn()
  const exec = vi.fn<ExecHostContext['exec']>()
  const cancelled = vi.fn()
  const hosts: Pick<ExecHostRegistry, 'handle' | 'define'> = {
    handle: id => brandString<ExecHostHandle>(id),
    define: (fn, options) => async (handle, args, { signal }) => {
      requests(handle, structuredClone(args))
      const host: Pick<ExecHostContext, 'cwd' | 'ripgrep' | 'exec' | 'signal'> = {
        cwd: defaultRoot, ripgrep: binary, exec, signal,
      }
      signal.addEventListener('abort', cancelled, { once: true })
      try {
        return options.result.parse(await fn(args, host as Parameters<typeof fn>[1]))
      } finally {
        signal.removeEventListener('abort', cancelled)
      }
    },
  }
  ctx.provide('execHosts', hosts as ExecHostRegistry)
  await ctx.plugin(Search, { sampleOverCapGlobResults: false })
  const controller = new AbortController()
  function call(name: 'glob' | 'grep', cwd?: string) {
    const origin = ctx.tools.get(name)!
    const resolveHost = () => ({ id: brandString<ToolHostId>('remote-ci'), ...cwd !== undefined ? { cwd } : {} })
    return executeDefinitionFixture(ctx, { ...origin, origin, resolveHost }, {
      name, arguments: name === 'glob' ? glob : grep,
      callId: brandString<ToolCallId>(`remote-${name}`), signal: controller.signal,
      agent: { session: { header: { id: 'local-session', cwd: local } } } as never,
    })
  }
  onTestFinished(() => { expect(forbidden).not.toHaveBeenCalled() })
  return { call, requests, exec, controller, cancelled }
}

function success(stdout: string) {
  return { stdout, stderr: '', exitCode: 0, signal: null, stdoutTruncated: false, stderrTruncated: false }
}

describe('olumi search on a simulated exec host', () => {
  it('sends the original glob to the selected cwd even when the local workspace excludes its prefix', async () => {
    const { call, requests, exec } = await fixture()
    const path = 'work/day/task/TICKET.md'
    exec.mockResolvedValue(success(`${remoteRoot}/${path}\n`))
    const result = await call('glob', remoteRoot)
    const argv = buildGlobCommand(glob)
    expect(requests.mock.calls).toStrictEqual([['remote-ci', { argv, cwd: remoteRoot }]])
    expect(exec.mock.calls).toStrictEqual([[[binary, '--no-config', ...argv], { cwd: remoteRoot }]])
    expect(result.value).toEqual({ root: '.', paths: [path] })
  })

  it('uses the host default cwd and keeps grep hits excluded by local rules', async () => {
    const { call, requests, exec } = await fixture()
    exec.mockResolvedValue(success(JSON.stringify({
      type: 'match', data: { path: { text: `${defaultRoot}/hit.ts` }, line_number: 3, lines: { text: 'remote only\n' } },
    }) + '\n'))
    const result = await call('grep')
    const argv = buildGrepCommand(grep)
    expect(requests.mock.calls).toStrictEqual([['remote-ci', { argv, cwd: undefined }]])
    expect(exec.mock.calls).toStrictEqual([[[binary, '--no-config', ...argv], { cwd: defaultRoot }]])
    expect(result.value).toEqual({ matches: [{ path: 'hit.ts', lineNumber: 3, line: 'remote only' }] })
  })

  it('reports the remote start failure without retrying locally', async () => {
    const { call, exec } = await fixture()
    exec.mockRejectedValue(new ExecHostError('remote failure', 'EXEC_HOST_RUN_FAILED', {
      remote: { name: 'Error', message: 'remote rg unavailable' },
    }))
    const result = await call('grep', remoteRoot)
    expect(result.error?.info?.code).toBe('SEARCH_FAILED')
    expect(JSON.stringify(result.content)).toContain('remote rg unavailable')
    expect(exec).toHaveBeenCalledTimes(1)
  })

  it('propagates cancellation to the in-flight remote search', async () => {
    const { call, exec, controller, cancelled } = await fixture()
    exec.mockImplementation(() => {
      controller.abort()
      return Promise.reject(new Error('remote execution cancelled'))
    })
    const result = await call('glob', remoteRoot)
    expect(exec).toHaveBeenCalledTimes(1)
    expect(cancelled).toHaveBeenCalledTimes(1)
    expect(result.error?.info?.code).toBe('SEARCH_ABORTED')
  })
})
