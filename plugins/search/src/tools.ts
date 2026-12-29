/** Local-only, read-only code search. No file observations are emitted. */
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type {} from '@deepseek-ai/dsh-working-directory'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import { empty, type Page, type Request } from './answer.ts'
import { acquire } from './pool.ts'
import { snapshot, SearchFailure } from './workspace.ts'
import type { Config } from './index.ts'

const file = { type: 'string', required: true, description: 'Local workspace source file.' } as const
const path = { type: 'string', description: 'Local file or directory. Defaults to the workspace.' } as const
const line = { type: 'integer', description: '1-based line.' } as const
const column = { type: 'integer', description: '1-based UTF-16 column on the symbol.' } as const
const common = {
  offset: { type: 'integer', description: 'Continue with next_offset (starts at 0).' },
  limit: { type: 'integer', description: 'Maximum number of results, up to 50.' },
} as const
const specs = [
  { name: 'code_outline', description: 'List declarations in source order without bodies. Use code_symbol for a known symbol.',
    parameters: { file_path: file, depth: { type: 'integer', description: '1 for top-level only; omit for all levels.' } } },
  { name: 'code_symbol', description: 'Find a definition at file_path + line + column, or by exact name within path. For ambiguity, retry at a candidate position. Use read before editing.',
    parameters: { file_path: { type: 'string' }, line, column, path, name: { type: 'string', description: 'Simple or qualified declaration name.' },
      include_body: { type: 'boolean', description: 'Return source for one unique declaration.' },
      body_offset: { type: 'integer', description: 'Continue with next_body_offset (zero-based UTF-16).' } } },
  { name: 'ast_grep', description: 'Find syntax, not literal text (use grep). Match one statement or expression, e.g. $OBJ.save($$$ARGS).',
    parameters: { path, language: { type: 'string', required: true, description: 'ts, tsx, js, jsx or python.' }, pattern: { type: 'string', required: true } } },
  { name: 'code_references', description: 'Check impact: locate definitions and references, or request implementations. References are not necessarily calls.',
    parameters: { file_path: file, line: { ...line, required: true }, column: { ...column, required: true }, mode: { type: 'string', enum: ['references', 'implementations'] } } },
  { name: 'code_diagnostics', description: 'Check current file errors and warnings, optionally within inclusive lines. Only ok means analysis completed.',
    parameters: { file_path: file, start_line: line, end_line: line } },
] as const

type Args = {
  file_path?: string
  path?: string
  line?: number
  column?: number
  depth?: number
  name?: string
  pattern?: string
  language?: string
  mode?: string
  include_body?: boolean
  body_offset?: number
  offset?: number
  limit?: number
  start_line?: number
  end_line?: number
}
const languages = new Map([['ts', 'ts'], ['typescript', 'ts'], ['js', 'js'], ['javascript', 'js'], ['tsx', 'tsx'], ['jsx', 'jsx'], ['py', 'py'], ['python', 'py']])

function invalid(reason: string): never { throw new ToolArgsError([reason]) }

function validate(tool: string, args: Args) {
  for (const [name, value] of Object.entries(args)) {
    if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < (name.endsWith('offset') ? 0 : 1))) invalid(`Invalid ${name}`)
    if (typeof value === 'string' && (!value.trim() || value.length > 4096 || value.includes('\0'))) invalid(`Invalid ${name}`)
  }
  if (args.start_line && args.end_line && args.start_line > args.end_line) invalid('start_line must not exceed end_line')
  if (tool === 'code_symbol') {
    const invalidName = args.line || args.column || (args.path && args.file_path)
    if (args.name ? invalidName : !args.file_path || !args.line || !args.column || args.path) {
      invalid('Use name with an optional scope, or file_path + line + column.')
    }
    if (args.body_offset !== undefined && !args.include_body) invalid('body_offset requires include_body')
  }
}

function authority(ctx: Context, { agent, host, parent }: Pick<ToolRunContext, 'agent' | 'host' | 'parent'>) {
  if (!agent || host || parent?.host) return
  const fs = agent.ctx.get('fs')
  if (!fs || agent.ctx[Context.isolate].fs !== ctx[Context.isolate].fs) return
  for (const name of ['grep', 'glob', 'read']) {
    const tool = ctx.tools.getRegistration(name, agent)
    if (!tool || !ctx.tools.admitsRegistration(tool, agent)) return
  }
  const policy = agent.ctx.get('sandboxPolicy')?.resolve({ session: agent.session, ...parent && { parent: parent.token } })
  if (fs.sandboxMode && !policy) return
  return { fs, domain: [fs.sandboxMode, policy?.mode, policy?.workspaceRoot, policy?.pinnedWorkspaceRoot, policy?.additionalWritableRoots] }
}

/** @param ctx - original preset scope, not the ripgrep subprocess adapter.
 * @param config - resolved plugin limits.
 */
export function registerCodeTools(ctx: Context, config: Required<Config>) {
  const lease = acquire(ctx)
  const timeoutMs = Math.min(config.timeoutMs, 15000)
  const maxBytes = Math.min(16384, config.rawOutputMaxBytes, config.searchMetaMaxBytes)
  const maxItems = Math.min(50, config.globMaxResults, config.grepMaxMatches)
  async function execute(tool: string, args: Args, exec: ToolRunContext): Promise<Page> {
    validate(tool, args)
    const access = authority(ctx, exec)
    if (!access || !exec.agent) return empty('unavailable', 'Requires local read and search access. Use the available glob, grep or read tools.')
    const language = args.language && languages.get(args.language.toLowerCase())
    if (args.language && !language) return empty('unsupported', 'Use TS, TSX, JS, JSX or Python, or grep for literal text.')
    const user = lease.user(exec.agent)
    const signal = AbortSignal.any([exec.signal, user.controller.signal, AbortSignal.timeout(timeoutMs)])
    const release = lease.pool.reserve()
    if (!release) return empty('not_ready', 'Analysis busy. Retry after another query finishes.')
    let job: Promise<Page> | undefined
    const cancelled = Promise.withResolvers<never>()
    const abort = () => { cancelled.reject(signal.reason) }
    const semantic = tool === 'code_diagnostics' || tool === 'code_references' || (tool === 'code_symbol' && !args.name)
    try {
      const cwd = await ctx.workingDirectory.ensure(exec.agent, signal)
      const source = await snapshot(access.fs, cwd, args.file_path ?? args.path ?? '.', semantic, language, signal)
      if (args.file_path && !source.single) invalid('Expected a file, not a directory.')
      const req: Request = {
        tool, scope: source.scope, prefix: source.prefix, path: source.path, offset: args.offset ?? 0,
        limit: Math.min(maxItems, args.limit ?? maxItems), maxBytes, depth: args.depth,
        name: args.name, pattern: args.pattern, language, from: args.start_line, to: args.end_line,
        body: args.include_body ? args.body_offset ?? 0 : undefined,
      }
      if (semantic) {
        let action: 'definition' | 'references' | 'implementations' | 'diagnostics' = 'definition'
        if (tool === 'code_diagnostics') action = 'diagnostics'
        if (tool === 'code_references') action = args.mode === 'implementations' ? 'implementations' : 'references'
        req.query = { action, path: req.path, line: args.line ?? 1, column: args.column ?? 1 }
      }
      const domain = JSON.stringify(access.domain)
      const key = createHash('sha256').update(JSON.stringify([domain, source.identity, source.python, config.codeIdleMs])).digest('hex')
      if (domain !== JSON.stringify(authority(ctx, exec)?.domain)) return empty('retry', 'Access changed. Repeat the query.')
      signal.throwIfAborted()
      signal.addEventListener('abort', abort, { once: true })
      job = lease.pool.run(user.owner, key, config.codeIdleMs, source.files, req, source.python, signal)
      const result = await Promise.race([job, cancelled.promise])
      await source.verify()
      if (domain !== JSON.stringify(authority(ctx, exec)?.domain) || cwd !== await ctx.workingDirectory.ensure(exec.agent, signal)) {
        return empty('retry', 'Access changed. Repeat the query.')
      }
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (signal.aborted) return empty('cancelled', 'Cancelled or timed out. Retry with a narrower scope.')
      if (error instanceof ToolArgsError) throw error
      if (error instanceof SearchFailure) return empty(error.status, error.message)
      return empty('failed', 'Could not read or analyze this project. Check access and dependencies, retry or use grep and read.')
    } finally {
      signal.removeEventListener('abort', abort)
      // The caller can stop waiting before a cancelled queue entry drains.
      // Keep its read reservation while the queue still owns the snapshot.
      if (job) void job.then(release, release)
      else release()
    }
  }
  const definitions = specs.map((spec) => {
    const parameters = { ...spec.parameters, ...common }
    return defineTool({
      name: spec.name, description: `${spec.description} Positions are 1-based UTF-16; ends exclusive.`,
      readOnly: true, parameters, timeoutMs, isConcurrencySafe: () => true,
      output: {
        schema: { type: 'object', additionalProperties: true, properties: {
          status: { type: 'string', required: true }, scope: { type: 'string', required: true },
          truncated: { type: 'boolean', required: true }, results: { type: 'array', required: true, items: { type: 'object', additionalProperties: true } },
        } },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      async execute(args, exec) {
        if (Object.keys(args).some(k => !Object.hasOwn(parameters, k))) invalid('Unexpected argument for this code query.')
        const result = await execute(spec.name, args, exec)
        if (Buffer.byteLength(JSON.stringify(result)) > maxBytes) throw new ToolArgsError(['Search output cap too small.'])
        return result
      },
    })
  })
  for (const tool of definitions) ctx.tools.register(tool)
  // Delegated allow/deny lists are applied after mounting the inherited preset.
  // Mask only our own registrations; execution rechecks the live scope as well.
  ctx.on('agent/created', ({ agent }) => {
    const inherited = definitions.filter(tool => ctx.tools.getRegistration(tool.name, agent) === tool)
    if (inherited.length && !authority(ctx, { agent })) agent.ctx.tools.restrict({ deny: inherited.map(tool => tool.name) })
    return undefined
  }, { global: true })
}
