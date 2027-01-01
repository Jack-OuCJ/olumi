import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import { latest, preview, rotate, seal } from './backup-rotation.mjs'
import { withBackupLock } from './backups.mjs'
import { observeExits, waitForOwner, waitForRelease, writers } from './manual-macos.mjs'
import { inventory, upgrade } from './manual-upgrade.mjs'

async function confirmInstall() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('安装须由机主在独立终端确认')
  const input = createInterface({ input: process.stdin, output: process.stdout })
  try {
    console.log('请机主确认上述目标、备份范围、自动轮换和现在切换。输入「确认切换」继续，其他输入取消。')
    for await (const line of input) return line === '确认切换'
    return false
  } finally { input.close() }
}

async function macOS() {
  const home = homedir(), desktop = join(process.cwd(), 'apps/desktop')
  const load = name => import(pathToFileURL(join(desktop, 'scripts', `macos-${name}.ts`)))
  const { installedMacOSApp, loadMacOSRename } = await load('local-install')
  const { withStagedMacOSBuild } = await load('local-build')
  const { runningPid, verifyHost, reopen } = await load('deployment-runtime')
  const { withDesktop } = await load('deployment-client')
  const { deploymentDatabases } = await load('deployment-databases')
  const koffi = createRequire(join(desktop, 'package.json'))('koffi')
  const rename = await loadMacOSRename()
  return {
    home, installedMacOSApp, runningPid, verifyHost, reopen, deploymentDatabases, withStagedMacOSBuild, confirmInstall,
    exchange: (from, to) => rename(from, to, true),
    observe: pids => observeExits(koffi, pids),
    status: pid => withDesktop(join(home, '.dsh/deploy', `${pid}.sock`), pid, async client => client.ready),
    verifySignature(bundle) {
      execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle], { env: {}, timeout: 60_000, stdio: 'pipe' })
    },
  }
}

function owned(path) {
  const stat = fs.lstatSync(path)
  assert.ok(fs.realpathSync(path) === path && stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o022),
    `数据目录必须由本人拥有且不可重定向或由他人写入：${path}`)
}

function dataRoots(home, directories) {
  const dsh = join(home, '.dsh')
  const roots = { profile: join(dsh, 'profiles/desktop') }
  for (const [key, path] of Object.entries({
    sessions: join(dsh, 'sessions'), attachments: join(dsh, 'attachments'), storages: join(dsh, 'storages'),
    state: join(dsh, 'state'), search: join(dsh, 'cache/session-search'),
    electron: join(home, 'Library/Application Support/@deepseek-ai/dsh-desktop'),
  })) {
    if (fs.lstatSync(path, { throwIfNoEntry: false })) roots[key] = path
  }
  directories.forEach((path, index) => { roots[`extra-${index}`] = path })
  const seen = [join(dsh, 'backups'), join(home, 'Applications'), process.cwd()]
  for (const path of Object.values(roots)) {
    owned(path)
    assert.ok(!seen.some(other => path === other || path.startsWith(other + sep) || other.startsWith(path + sep)),
      `备份目录重叠：${path}`)
    seen.push(path)
  }
  return roots
}

async function waitForQuit(events, status, original) {
  await waitForOwner({ poll: events.poll, async status() {
    try { assert.deepEqual(await status(original.pid), original); return 'ready' }
    catch (error) {
      if (error.code === 'DESKTOP_DEPLOYMENT_REFUSED') return 'busy'
      if (['ENOENT', 'ECONNREFUSED', 'ECONNRESET', 'EPIPE'].includes(error.code)
        || error.message === 'Desktop disconnected before acknowledging deployment') return 'closing'
      throw error
    }
  } })
}

async function launch(platform, app, pid, target, verify) {
  console.log('正在后台重开一次…')
  const next = await platform.reopen(app, pid), deadline = performance.now() + 150_000
  while (performance.now() < deadline) {
    assert.equal(platform.runningPid(app), next)
    let ready
    try { ready = await platform.status(next) }
    catch (error) {
      if (!['ENOENT', 'ECONNREFUSED', 'DESKTOP_DEPLOYMENT_NOT_READY'].includes(error.code)) throw error
      await delay(1000); continue
    }
    assert.ok(ready.pid === next && ready.commit === target.commit && ready.version === target.version, '新版进程或版本不符')
    verify(app, 'new')
    await platform.verifyHost(app, ready)
    return ready
  }
  throw Error('新版服务未就绪，请勿重复启动')
}

export async function deployLocal(request, platform) {
  platform ??= await macOS()
  const { source, target, product, check, directories, inspectBundle, recheck } = request
  const { home, installedMacOSApp, runningPid, status, deploymentDatabases } = platform
  const apps = join(home, 'Applications'), app = join(apps, 'olumi.app')
  const dsh = join(home, '.dsh'), parent = join(dsh, 'backups')
  owned(dsh)
  const roots = dataRoots(home, directories)
  const watched = [app, ...Object.values(roots)]
  assert.equal(installedMacOSApp(apps), app)
  const pid = runningPid(app)
  assert.ok(pid, '请保持现有 olumi 运行')
  const builds = { old: inspectBundle(app), new: target }
  function verify(bundle, kind) {
    assert.equal(fs.realpathSync(bundle), bundle)
    assert.deepEqual(inspectBundle(bundle), builds[kind], '应用身份或摘要不符')
    platform.verifySignature(bundle)
  }
  async function currentHost() {
    const ready = await status(pid)
    assert.ok(ready.pid === pid && ready.hostPid !== pid && ready.commit === builds.old.commit && ready.version === builds.old.version,
      '当前程序与安装包不符')
    await platform.verifyHost(app, ready)
    return ready
  }
  const original = await currentHost()
  const databases = deploymentDatabases(original.hostPid, inventory(roots, request.databases))
  assert.ok(databases.length, '未发现可核验的数据库')
  for (const db of databases) {
    assert.ok(Object.values(roots).some(root => db.startsWith(root + sep)), `请用 --data-dir 指定数据库所属数据目录：${db}`)
  }
  console.log('安装目标：', app, '版本：', target.version, '产品提交：', product)
  console.log('停机备份范围：', Object.values(roots), '数据库数：', databases.length)
  console.log('成功后自动轮换受管备份，默认保留最近三次。需长期保留的版本请在部署前用 backups keep 标记。')
  const events = platform.observe([pid, original.hostPid])
  try {
    verify(app, 'old'); verify(source, 'new')
    writers(watched)
    recheck()
    if (check) {
      assert.ok(!events.poll())
      console.log('只读预检通过。请先保存工作，退出会中断运行中的任务。')
      return
    }
    if (await platform.confirmInstall() !== true) throw Error('机主已取消安装')
    recheck()
    assert.deepEqual(dataRoots(home, directories), roots, '备份范围已变化')
    assert.deepEqual(await currentHost(), original)
    fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
    owned(parent)
    assert.equal(fs.statSync(parent).dev, fs.statSync(app).dev, '备份与应用必须在同一卷')
    const record = join(parent, `olumi-v2-${randomUUID()}`)
    return await withBackupLock(parent, record, async () => {
      console.log('正在校验版本并准备副本，请先不要退出。备份目录：', record)
      const basis = latest(parent)
      let complete = false
      await platform.withStagedMacOSBuild(dirname(dirname(source)), async pending => {
        assert.equal(pending, source)
        complete = await upgrade({ app, source, roots, record, basis, builds, verify, recheck, databases, exchange: platform.exchange,
          async confirmRunning() {
            assert.equal(runningPid(app), pid)
            assert.deepEqual(await currentHost(), original)
            assert.ok(!events.poll())
          },
          async wait() {
            recheck()
            assert.deepEqual(await currentHost(), original)
            assert.deepEqual(deploymentDatabases(original.hostPid, databases), databases, '活动数据库已变化')
            assert.ok(!events.poll(), '程序提前退出')
            console.log('监测已就绪。请在两分钟内亲自按 ⌘Q，如有弹窗请点「退出」。请勿自行重开。')
            await waitForQuit(events, status, original)
            await delay(1500)
            assert.ok(!(await waitForRelease(watched)).length, '仍有可写或未确认的文件占用')
            recheck()
          },
          stopped() {
            assert.equal(installedMacOSApp(apps), app)
            assert.ok(!writers(watched).length, '仍有可写或未确认的文件占用')
            assert.equal(runningPid(app), undefined, '应用已重开')
            assert.deepEqual(dataRoots(home, directories), roots, '数据目录发生变化')
          },
          async launch() {
            const ready = await launch(platform, app, pid, target, verify)
            return { ...ready, app, digest: target.digest, product }
          },
        })
      })
      if (complete) {
        try {
          seal(record)
          const plan = preview(parent, app)
          if (plan.candidates.length) console.log('已轮换受管备份：', rotate(parent, app, plan.token))
        } catch (error) {
          console.warn('部署已成功，备份登记或轮换中止，请核对备份列表。', error.message.split('\n')[0])
        }
      }
      return record
    })
  } finally { events.close() }
}
