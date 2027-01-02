import type { Context, Events } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-compaction-basic'

interface SessionPolicy {
  threshold(id: string, action?: Parameters<Events['olumi/threshold']>[0]['action']): ReturnType<Events['olumi/threshold']>
  pressure(id: string): ReturnType<Events['olumi/pressure']>
}

export declare function apply(ctx: Context, config: object, observe: (listener: () => void) => () => void, policy: SessionPolicy): void
