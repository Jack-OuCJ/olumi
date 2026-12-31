import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { builtins, lock } from '../scripts/engine.mjs'

const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8')

test('Web and Desktop share one version-locked UI supplier without the old Dock plugin', () => {
  assert.deepEqual(builtins.filter(id => id === 'ui' || id === 'desktop-ui'), ['ui'])
  const pkg = JSON.parse(read('plugins/ui/package.json'))
  assert.equal(pkg.name, '@deepseek-ai/dsh-client-olumi-ui')
  assert.equal(pkg.version, lock.version)
  assert.equal(pkg.exports['./client'].default, './lib/client.js')
  const patch = read('engine/patches/integration.patch')
  assert.equal(patch.match(/^\+    - id: olumi-ui$/gm)?.length, 1)
  assert.doesNotMatch(patch, /olumi-desktop-ui/)
  const {files} = JSON.parse(read('engine/overlay.json'))
  assert.ok(files.some(({to}) => to === 'packages/client/olumi-ui/src/client/index.ts'))
  assert.ok(!files.some(({from}) => /^(plugins\/desktop-ui|examples)\//.test(from)))
  assert.ok(pkg.files.includes('NOTICE.md') && pkg.files.includes('lib/client.*.js'))
})
