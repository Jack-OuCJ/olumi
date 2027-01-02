/** Session-local overrides for the basic compaction policy. */
import type { Context, Events as HostEvents } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { EpochHeader, Session } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'
import type { PreparedLlmCall } from '@deepseek-ai/dsh-llm'
import { ManualCompactionError, type CompactionResult } from '@deepseek-ai/dsh-compaction'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import { appendPluginRecord, pluginRecordOf } from '@deepseek-ai/dsh-session-store'
import { z } from 'zod'
import type { ResolvedConfig } from './types.ts'
import { resolveCompactSpec, resolveTargetPolicy } from './config.ts'
import { inputBudget } from './output-cap.ts'
import { selectCompactableRange, type compactSurfaceRegion } from './region.ts'

const key = 'plugin:olumi/compaction'
const percent = z.number().int().min(20).max(95).nullable()
const record = z.object({
  sessionId: z.string(), percent,
  error: z.enum(['budget', 'unavailable', 'failed', 'insufficient', 'persistence']).optional(),
})
type Policy = z.infer<typeof record>
type OlumiAgentScope = ThisParameterType<HostEvents['agent/pre-step']>
/** Write one session override, or retry the last failed attempt. */
export type ThresholdAction = 'retry' | { percent: number | null }

type Failure = NonNullable<Policy['error']>
/** Last confirmed policy and the current route budget. */
export interface ThresholdState {
  percent: number | null
  status: 'idle' | 'pending' | 'compacting' | 'blocked'
  used: number | null
  window: number | null
  maxPercent: number | null
  error: Failure | 'invalid' | null
}
interface Route {
  window: number | undefined
  toolUpdate: PreparedLlmCall['toolUpdate']
}
/** Host-only token measurement for the tools and messages of this route. */
export interface SessionPressure {
  provider: string
  model: string
  header: EpochHeader
  window: number
  measurement: TokenMeasurement
  deferred: string[]
  projectsImagesToText?: boolean
  maxPercent: number
  output: number
}

type ManualAttempt = 'failed' | 'insufficient' | 'persistence'

interface Activity {
  pending: boolean
  waitingForIdle?: boolean
  lifetime?: AbortSignal
  manual?: boolean
  manualAttempt?: ManualAttempt
  summary?: Promise<CompactionResult>
  writing?: Promise<ThresholdState['error']>
  beforeCommit?: Policy
  retry?: PromiseWithResolvers<undefined>
}
type Compact = (agent: Agent, signal: AbortSignal, range: NonNullable<ReturnType<typeof selectCompactableRange>>,
  options: Parameters<typeof compactSurfaceRegion>[5]) => Promise<CompactionResult>

declare module '@deepseek-ai/dsh-session/types' {
  interface PluginRecordMap {
    [key]: Policy
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Read or change this Agent's policy through the preset's isolated backend.
     * @param payload - live Agent and optional change or retry request.
     * @mode serial
     */
    'olumi/threshold'(this: OlumiAgentScope, payload: {
      agent: Agent
      action?: ThresholdAction | undefined
    }): Promise<ThresholdState | undefined>
    /**
     * Read current route pressure for host-side categorization only.
     * @param payload - live owner of this surface.
     * @mode serial
     */
    'olumi/pressure'(this: OlumiAgentScope, payload: { agent: Agent }): Promise<SessionPressure | undefined>
  }
}

const projection = {
  key: 'olumiCompaction', stateVersion: 1, stateSchema: record,
  init: header => ({ sessionId: header.id, percent: null }),
  apply(state, event) {
    const entry = pluginRecordOf(event)
    if (entry?.type !== key) return state
    const parsed = record.safeParse(entry.data)
    return parsed.success && parsed.data.sessionId === state.sessionId ? parsed.data : state
  },
} satisfies ProjectionDefinition<'olumiCompaction', Policy>

/** The preset owns all listeners, independently of the presentation connection. */
export class SessionThresholds {
  private policies!: ProjectionHandle<Policy>
  private readonly active = new WeakMap<Agent, Activity>()

  constructor(private readonly ctx: Context, private readonly config: ResolvedConfig, private readonly compact: Compact) {}

  /** Register only once replay is available. */
  async install(): Promise<void> {
    this.policies = await this.ctx.sessionProjections.register(projection)
    this.ctx.on('olumi/threshold', ({ agent, action }) => this.update(agent, action))
    this.ctx.on('olumi/pressure', ({ agent }) => this.pressure(agent))
    this.ctx.on('agent/created', ({ agent, signal }) => {
      if (signal) this.activity(agent).lifetime = signal
    })
    this.ctx.on('session/event', (session, event) => {
      if (event.type !== 'model/selection') return
      const agent = this.ctx.get('agents')?.get(session.id)
      if (agent?.session === session && this.explicit(agent)) this.schedule(agent)
    })
    this.ctx.on('agent/request-ready', async ({ agent, signal, window, toolUpdate }) => {
      const state = this.active.get(agent)
      if (!this.explicit(agent) && !state?.writing && !state?.manualAttempt) return
      return this.admit(agent, signal, { window, toolUpdate })
    })
    this.ctx.on('agent/turn-stopping', async ({ agent, signal }) => {
      if (this.explicit(agent)) await this.check(agent, signal)
    })
    this.ctx.on('agent/status', ({ agent, status }) => {
      if (status === 'idle' && this.active.get(agent)?.pending) this.schedule(agent)
    })
  }

  /** Auto must not race the first request released by overlapping manual work and a policy write. */
  explicit(agent: Agent): boolean {
    const state = this.active.get(agent)
    return this.confirmed(agent).percent !== null || Boolean(state?.writing && (state.manual || state.manualAttempt))
  }

  private confirmed(agent: Agent): Policy {
    return this.active.get(agent)?.beforeCommit ?? this.policies.stateOf(agent.session)
  }

  /** Share an idle transaction, never turn-owned work, with the manual command. */
  idleSummary(agent: Agent): Promise<CompactionResult> | undefined {
    return agent.status === 'idle' ? this.active.get(agent)?.summary : undefined
  }

  /** Keep the original command's settlement and check any policy saved during it. */
  async manual(agent: Agent, operation: Promise<CompactionResult | null>): Promise<CompactionResult | null> {
    const state = this.activity(agent)
    state.manual = true
    let outcome: ManualAttempt = 'failed'
    try {
      const result = await operation
      outcome = 'insufficient'
      return result
    } catch (error) {
      if (error instanceof ManualCompactionError && error.code === 'persistence') outcome = 'persistence'
      throw error
    } finally {
      delete state.manual
      if (state.pending || state.writing || (outcome === 'persistence' && this.explicit(agent))) {
        // Maintenance may already have released queued work. Whichever check
        // owns admission must price this attempt, not start another one.
        state.manualAttempt = outcome
        if (agent.status === 'idle') this.schedule(agent)
      }
    }
  }

  private activity(agent: Agent): Activity {
    let state = this.active.get(agent)
    if (!state) {
      state = { pending: false }
      this.active.set(agent, state)
    }
    return state
  }

  private async pressure(agent: Agent, signal?: AbortSignal, request?: Route): Promise<SessionPressure | undefined> {
    const { session } = agent
    const previous = session.requestHeader()
    const selected = request ? previous?.config : agent.model.current()
    if (!selected) return undefined
    const { provider, model } = selected
    try {
      const info = request ? undefined : await this.ctx.llm.resolveModelInfo(provider, model, signal)
      if (!request) {
        const current = agent.model.current()
        if (current?.provider !== provider || current.model !== model || previous !== session.requestHeader()) {
          return await this.pressure(agent, signal)
        }
      }
      const window = request ? request.window : info?.context?.contextWindow
      if (!window || !Number.isSafeInteger(window) || window < 0) return undefined
      const same = previous?.config.provider === provider && previous.config.model === model
      const output = same ? previous.config.maxTokens : agent.options.maxTokens
      const header: EpochHeader = same ? previous : {
        config: { ...selected, ...output === undefined ? {} : { maxTokens: output } },
        ...previous?.tools === undefined ? {} : { tools: previous.tools },
      }
      const deferred: string[] = []
      if ((request ?? info)?.toolUpdate && header.tools?.some(t => t.deferLoading)) {
        const loaded = new Set(session.toolHistory().updates.flatMap(update => update.additions.map(t => t.name)))
        for (const t of header.tools) if (t.deferLoading && !loaded.has(t.name)) deferred.push(t.name)
      }
      const measurement = this.ctx.tokenMeter.measure(session, header, deferred.length ? new Set(deferred) : undefined)
      if (!Number.isSafeInteger(measurement.totalTokens) || measurement.totalTokens < 0) return undefined
      const reserve = output ?? info?.defaultMaxTokens ?? 0
      const policy = resolveTargetPolicy(this.config, selected)
      const summaryLimit = policy.summarizationProvider ? window : inputBudget(policy.minSummaryTokens, window)
      const budget = Math.min(window - Math.max(reserve, policy.headroomTokens), summaryLimit)
      const maxPercent = Math.max(0, Math.min(95, Math.floor(100 * budget / window)))
      return {
        provider, model, header, window, measurement, deferred, maxPercent, output: reserve,
        ...info ? { projectsImagesToText: info.inputModalities !== undefined && !info.inputModalities.includes('image') } : {},
      }
    } catch {
      signal?.throwIfAborted()
      this.ctx.logger.warn('Context pressure unavailable (measurement or model resolution failed)')
      return undefined
    }
  }

  private spec(p: SessionPressure, target: number) {
    if (target > p.maxPercent) return undefined
    const policy = resolveTargetPolicy(this.config, p)
    try {
      return resolveCompactSpec({ ...policy, thresholdRatio: target / 100 }, p.window, p.output)
    } catch {
      return undefined
    }
  }

  private async update(agent: Agent, action?: ThresholdAction): Promise<ThresholdState> {
    const state = this.activity(agent)
    let error: ThresholdState['error'] = null
    if (action !== undefined) {
      const write = () => this.save(agent, action)
      const task = state.writing ? state.writing.then(write, write) : write()
      state.writing = task
      try {
        error = await task
      } finally {
        if (state.writing === task) delete state.writing
      }
      if (!error) this.schedule(agent)
    }
    const p = await this.pressure(agent)
    const policy = this.confirmed(agent)
    let status: ThresholdState['status'] = 'idle'
    if (state.summary || state.manual) status = 'compacting'
    else if (policy.error) status = 'blocked'
    else if (state.pending) status = 'pending'
    return {
      percent: policy.percent, status, used: p?.measurement.totalTokens ?? null,
      window: p?.window ?? null, maxPercent: p?.maxPercent ?? null, error: error ?? policy.error ?? null,
    }
  }

  private async checkpoint(session: Session): Promise<void> {
    if (!await this.ctx.sessions.flush(session)) {
      throw new ManualCompactionError('persistence', 'No session checkpoint listener acknowledged the write')
    }
  }

  private async save(agent: Agent, action: ThresholdAction): Promise<ThresholdState['error']> {
    const { session } = agent
    const original = this.policies.stateOf(session)
    const target = action === 'retry' ? original.percent : action.percent
    if (!percent.safeParse(target).success) return 'invalid'
    if (target !== null) {
      const p = await this.pressure(agent)
      if (!p) return 'unavailable'
      if (!this.spec(p, target)) return 'budget'
    }
    if (original.percent === target && action !== 'retry') return original.error ?? null
    if (action === 'retry' && !original.error) return null
    const state = this.activity(agent)
    state.beforeCommit = original
    try {
      appendPluginRecord(session, key, { sessionId: session.id, percent: target })
      await this.checkpoint(session)
      return null
    } catch {
      if (this.policies.stateOf(session) !== original) {
        try {
          appendPluginRecord(session, key, original)
          await this.checkpoint(session)
        } catch {
          this.ctx.logger.warn('Could not confirm threshold rollback (persistence failure)')
        }
      }
      return 'persistence'
    } finally {
      delete state.beforeCommit
    }
  }

  private schedule(agent: Agent): void {
    const state = this.activity(agent)
    state.pending = this.explicit(agent) || state.manualAttempt !== undefined
    if (state.retry) {
      state.retry.resolve(undefined)
      return
    }
    if (!state.pending || state.manual || state.summary || state.waitingForIdle || state.lifetime?.aborted || agent.status !== 'idle') return
    try {
      void agent.runMaintenance(signal => this.check(agent, signal)).catch(() => {
        this.ctx.logger.warn('Threshold check interrupted (maintenance failure)')
      })
    } catch {
      // Other maintenance leaves public status idle. Join its completion once;
      // a queued turn may already have consumed the check when it settles.
      state.waitingForIdle = true
      void agent.whenIdle().then(() => {
        delete state.waitingForIdle
        if (state.pending && this.ctx.get('agents')?.get(agent.id) === agent) this.schedule(agent)
      })
    }
  }

  private async admit(agent: Agent, signal: AbortSignal, request: Route): Promise<'rebuild' | void> {
    const state = this.activity(agent)
    for (;;) {
      signal.throwIfAborted()
      await this.check(agent, signal, request)
      signal.throwIfAborted()
      if (state.writing || state.pending) continue
      if (!this.policies.stateOf(agent.session).error) return
      // Keep the admitted step and its tool results. Only explicit recovery or
      // the Agent's cancellation can release this waiter, not a client closing.
      const retry = Promise.withResolvers<undefined>()
      state.retry = retry
      const stop = () => { retry.reject(signal.reason) }
      signal.addEventListener('abort', stop, { once: true })
      try {
        await retry.promise
        return 'rebuild'
      } finally {
        signal.removeEventListener('abort', stop)
        delete state.retry
      }
    }
  }

  private async check(
    agent: Agent, signal: AbortSignal, request?: Route, attempted?: ManualAttempt | { failedAt: number },
  ): Promise<void> {
    const state = this.activity(agent)
    const { session } = agent
    const read = () => this.policies.stateOf(session)
    const changed = () => state.pending || state.writing !== undefined
    while (state.writing) await state.writing
    attempted ??= state.manualAttempt
    delete state.manualAttempt
    const policy = read()
    state.pending = false
    if (policy.percent === null || policy.error) return
    const p = await this.pressure(agent, signal, request)
    signal.throwIfAborted()
    if (changed() || read() !== policy) return this.check(agent, signal, request, attempted)
    const block = (error: Failure) => {
      if (read() === policy) appendPluginRecord(session, key, { ...policy, error })
    }
    // A checkpoint can fail after the surface changed. A smaller surface
    // alone must not release a request under the same confirmed policy.
    if (attempted === 'persistence' || (typeof attempted === 'object' && attempted.failedAt === policy.percent)) {
      block('failed')
      return
    }
    if (!p) {
      block('unavailable')
      return
    }
    const spec = this.spec(p, policy.percent)
    if (!spec) {
      block('budget')
      return
    }
    const limit = p.window * policy.percent
    if (p.measurement.totalTokens * 100 < limit) return
    // Price the result against the latest confirmed policy without summarizing twice.
    if (attempted) {
      block(attempted === 'insufficient' ? 'insufficient' : 'failed')
      return
    }
    const range = selectCompactableRange(session, p.measurement, spec.retainTokens, true)
    if (!range) {
      block('insufficient')
      return
    }
    const idle = agent.status === 'idle'
    let outcome: 'insufficient' | { failedAt: number } = 'insufficient'
    try {
      state.summary = this.compact(agent, signal, range, {
        owner: idle ? null : 'current-turn', stability: idle ? 'selected-span' : 'whole-surface',
        quoteTokens: spec.quoteTokens, quoteBeforeSummary: spec.quoteBeforeSummary,
        includeFailedToolCalls: spec.includeFailedToolCalls, maxSummaryOmissions: spec.maxSummaryOmissions,
        toolResultLimits: spec.summaryToolResultLimits,
        checkpointLimitTokens: Math.ceil(limit / 100) - (p.measurement.totalTokens - range.tokens),
        flush: () => this.checkpoint(session),
      })
      await state.summary
    } catch {
      signal.throwIfAborted()
      outcome = { failedAt: policy.percent }
    } finally {
      delete state.summary
    }
    await this.check(agent, signal, request, outcome)
  }
}
