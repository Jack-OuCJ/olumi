import { sep } from 'node:path'
import { PACKAGE_NAME } from '../../contracts/src/package.ts'
import { createCacheFiles } from '../../engine/node/cache-file.ts'
import type { DshContext } from '../../engine/node/dsh.ts'
import { harnessPath } from '../../engine/node/harness-home.ts'
import { findPackageRoot } from '../../engine/node/package-root.ts'

/** Derived JSON cache paths and tight-permission readers/writers for this plugin. */
export const { cachePath, readJsonDocument, writeJsonDocument } = createCacheFiles(PACKAGE_NAME)

/** Persistent usage records live under `$DSH_HOME/olumi-ui/`, outside the derived cache. */
export function pluginPath(ctx: DshContext, ...segments: string[]): string {
  return harnessPath(ctx, PACKAGE_NAME, ...segments)
}

let cachedRoot: string | null = null

/** Locate the installed plugin package root once from this module's URL. */
export function packageRoot(): string {
  cachedRoot ??= findPackageRoot(import.meta.url, PACKAGE_NAME)
  return cachedRoot
}

/** Whether resolved path `target` lies inside `root` (case-insensitive on Windows, handles filesystem roots). */
export function insideRoot(target: string, root: string, strict = false): boolean {
  const normTarget = process.platform === 'win32' ? target.toLowerCase() : target
  const normRoot = process.platform === 'win32' ? root.toLowerCase() : root
  const prefix = normRoot.endsWith(sep) ? normRoot : normRoot + sep
  return strict ? normTarget.startsWith(prefix) : normTarget === normRoot || normTarget.startsWith(prefix)
}
