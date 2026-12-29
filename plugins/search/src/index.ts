/** Mount the original search tools with a private local ripgrep adapter. */
import type { Context } from '@deepseek-ai/cordis'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import * as Search from '@deepseek-ai/dsh-tool-fs-search'
import z from '@deepseek-ai/schemastery'
import { searchArguments } from './arguments.ts'
import { registerCodeTools } from './tools.ts'

export const name = 'olumi-search'
export const inject = Search.inject

/** All upstream limits and sampling options pass through unchanged. */
export interface Config extends Search.Config {
  /** Set false to load the original search plugin without argument changes. */
  enabled?: boolean
  /** Keep Olumi text search without code navigation when false. */
  codeIntelligence?: boolean
  /** Release idle project analyzers after this many milliseconds. */
  codeIdleMs?: number
}
export const Config: z<Config> = z.intersect([Search.Config, z.object({
  enabled: z.boolean().default(true), codeIntelligence: z.boolean().default(true), codeIdleMs: z.number().default(60000),
})])

/**
 * @param ctx - Existing tool scope; only the nested search plugin sees the adapter.
 * @param config - Original search settings and the local enhancement switch.
 */
export async function apply(ctx: Context, options: Config): Promise<void> {
  const { enabled, codeIntelligence, codeIdleMs, ...config } = options as Required<Config>
  const parent = ctx.subprocess
  if (!enabled || !parent.supportsLocalExecutionEnv) {
    await ctx.plugin(Search, config)
    return
  }
  const scope = ctx.isolate('subprocess')
  scope.provide('subprocess', {
    spawn(spec) {
      using resources = new DisposableStack()
      let argv: readonly string[]
      try {
        argv = searchArguments(spec.argv, spec.cwd, resources)
      } catch (error) {
        // Upstream maps every synchronous spawn error to SEARCH_FAILED without exposing its cause.
        ctx.logger.warn(`Cannot apply .dshignore; check its permissions and size before retrying: ${String(error)}`)
        throw error
      }
      const handle = parent.spawn({ ...spec, argv })
      const owned = resources.move()
      const release = () => { owned.dispose() }
      void handle.done.then(release, release).catch((error: unknown) => {
        ctx.logger.warn('Cannot remove search rules', error)
      })
      return handle
    },
  } satisfies Pick<SubprocessRuntime, 'spawn'>)
  await scope.plugin(Search, config)
  if (codeIntelligence && ctx.get('fs')) {
    if (!Number.isInteger(codeIdleMs) || codeIdleMs < 1 || codeIdleMs > 2147483647) throw new Error('Invalid codeIdleMs')
    registerCodeTools(ctx, options as Required<Config>)
  }
}
