import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

test('maintenance only accepts a direct record name and a fresh, locked preview', { skip: process.platform !== 'darwin' }, t => {
  const prefix = join(fs.realpathSync(tmpdir()), 'olumi-cli-')
  const home = fs.mkdtempSync(prefix)
  t.after(() => {
    assert.ok(home.startsWith(prefix) && fs.realpathSync(home) === home)
    fs.rmSync(home, { recursive: true })
  })
  const parent = join(home, '.dsh/backups'), guard = join(parent, 'olumi-deploy.lock')
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [join(import.meta.dirname, '../scripts/backups.mjs'), ...args], {
    env: { HOME: home }, encoding: 'utf8', stdio: 'pipe',
  }))
  assert.deepEqual(run('list'), { records: [], totalBytes: 0 })
  assert.equal(fs.existsSync(parent), false)
  fs.mkdirSync(join(home, 'Applications/olumi.app'), { recursive: true })
  fs.mkdirSync(join(parent, 'legacy'), { recursive: true })
  fs.writeFileSync(join(parent, 'legacy/data'), 'hello')
  const plan = run('preview')
  assert.deepEqual(plan.candidates, [])
  assert.equal(plan.totalBytes, 5)
  assert.deepEqual(run('list').records, plan.records)
  assert.deepEqual(fs.readdirSync(parent), ['legacy'])
  for (const command of ['keep', 'check']) {
    for (const input of ['legacy', '../backups/legacy', home]) assert.throws(() => run(command, input))
  }
  assert.throws(() => run('apply', '0'.repeat(64)))
  fs.writeFileSync(guard, 'busy', { flag: 'wx' })
  assert.throws(() => run('apply', plan.token))
  assert.equal(fs.readFileSync(guard, 'utf8'), 'busy')
  assert.deepEqual(fs.readdirSync(join(parent, 'legacy')), ['data'])
})
