import type { DshContext } from './dsh.ts'

/** Accept only the running application's storage root, never the user's default profile. */
export function harnessPath(ctx: DshContext, ...segments: string[]): string {
  const resolvePath = ctx.get('dshHomePath')
  if (typeof resolvePath !== 'function') throw new Error('Host storage path unavailable')
  return resolvePath(...segments)
}
