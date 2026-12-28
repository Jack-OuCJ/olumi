// Run after package:mac or package:mac --development, before changing build inputs.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const engine = join(root, '.olumi/engine')
// Use the record printed by trace, not a second, unchecked read of build.json.
const { command, artifacts } = JSON.parse(execFileSync(process.execPath, ['scripts/cli.mjs', 'trace'], { cwd: root }))
assert.ok(['mac', 'mac-development'].includes(command), 'Expected a staged macOS build')
assert.equal(artifacts.mac.path, `apps/desktop/.desktop-build/targets/mac-${process.arch}/local-install/olumi.app`)
const archive = join(engine, artifacts.mac.path, 'Contents/Resources/app.asar')
assert.equal(realpathSync(archive), archive)

// Only the extractor comes from the build tools. Never import the plugin in this process.
const desktop = createRequire(join(engine, 'apps/desktop/package.json'))
const builder = createRequire(desktop.resolve('app-builder-lib/package.json'))
using temp = mkdtempDisposableSync(join(tmpdir(), 'olumi-packaged-search-'))
const home = realpathSync(temp.path)
const dsh = join(home, 'app/dsh')
builder('@electron/asar').extractAll(archive, join(home, 'app'))
assert.equal(realpathSync(dsh), dsh)
execFileSync(process.execPath, [
  '--permission', `--allow-fs-read=${dsh}`, '--no-global-search-paths',
  '--experimental-import-meta-resolve', '--input-type=module',
], {
  cwd: dsh, env: { HOME: home, TMPDIR: home, DSH_HOME: join(home, '.dsh'), DSH_AGENTS_HOME: join(home, '.agents') },
  stdio: ['pipe', 'inherit', 'inherit'],
  input: `
    import assert from 'node:assert/strict'
    import { createHash } from 'node:crypto'
    import { readFileSync, realpathSync } from 'node:fs'
    import { registerHooks } from 'node:module'
    import { relative } from 'node:path'

    const files = new Set()
    function local(url) {
      const path = relative(process.cwd(), realpathSync(new URL(url)))
      assert.ok(path.startsWith('node_modules/'), 'Resolved outside packaged DSH: ' + path)
      files.add(path)
      return path
    }
    registerHooks({ load(url, context, next) {
      if (!url.startsWith('node:')) local(url)
      return next(url, context)
    } })

    const preset = import.meta.resolve('@deepseek-ai/dsh-sdk-preset/package.json')
    const name = '@deepseek-ai/dsh-olumi-search'
    assert.ok(JSON.parse(readFileSync(local(preset))).dependencies[name])
    const entry = import.meta.resolve(name, preset)
    const plugin = await import(entry)
    assert.equal(plugin.name, 'olumi-search')
    assert.equal(typeof plugin.apply, 'function')
    const manifest = JSON.parse(readFileSync(local(import.meta.resolve(name + '/package.json', preset))))
    const dependencies = Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies }).sort()
    for (const dep of dependencies) await import(import.meta.resolve(dep, entry))

    const hash = createHash('sha256')
    for (const file of [...files].sort()) hash.update(file).update(createHash('sha256').update(readFileSync(file)).digest())
    console.log(JSON.stringify({ entry: local(entry), dependencies, files: files.size, sha256: hash.digest('hex') }))
  `,
})
