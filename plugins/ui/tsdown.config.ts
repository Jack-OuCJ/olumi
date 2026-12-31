import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { TsdownPlugin, UserConfig } from 'tsdown'
import { packageAssetReference } from '../modules/src/assets.ts'
import { clientBundle } from '../tsdown.client.ts'
import { presentationPlugin } from './presentation/scripts/compile.mjs'

export default (options: Parameters<ReturnType<typeof clientBundle>>[0]): UserConfig[] => {
  return clientBundle(import.meta.dirname, ['src/index.ts'])(options).map(config => {
    if (!config.name?.endsWith('/client')) return config
    const input = process.env.OLUMI_UI_ASSET_STAGE
    const urls: Record<string, string> = {}
    const define = { ...config.define, __OLUMI_MASCOT_URLS__: '{}' }
    const plugins = [config.plugins, presentationPlugin(import.meta.dirname)]
    if (!input) return { ...config, plugins, define }

    // Emit through the browser bundle: the preset prunes unclaimed assets and DSH hashes the result.
    const { stage, files }: { stage: string; files: Record<string, string> } = JSON.parse(input)
    for (const file of Object.keys(files)) {
      const match = /^mascot\/((?:claudegirl|knitgirl)\/[a-z-]+)-[a-f0-9]{12}\.png$/.exec(file)
      if (!match?.[1]) throw Error('Invalid mascot asset name')
      urls[match[1]] = packageAssetReference(config.name.slice(0, -'/client'.length), file)
    }
    define.__OLUMI_MASCOT_URLS__ = JSON.stringify(urls)
    const assets: TsdownPlugin = {
      name: 'olumi-mascots',
      buildStart() {
        for (const [file, hash] of Object.entries(files)) {
          const path = join(stage, file)
          const stat = lstatSync(path)
          if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) throw Error('Invalid mascot stage')
          const source = readFileSync(path)
          if (createHash('sha256').update(source).digest('hex') !== hash) throw Error(`Changed mascot sheet: ${file}`)
          this.emitFile({ type: 'asset', fileName: `assets/${file}`, source })
        }
      },
    }
    return { ...config, plugins: [...plugins, assets], define }
  })
}
