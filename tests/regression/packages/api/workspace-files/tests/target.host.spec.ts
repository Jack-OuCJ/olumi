import { chmod, copyFile, mkdir, open, realpath, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as native from '@deepseek-ai/dsh-native-command'
import { DesktopFiles } from '../src/desktop-files.ts'
import { openWorkspace, signal } from './harness.ts'

async function workspace(nativeOpen = true) {
  const h = await openWorkspace('desktop-target-')
  onTestFinished(() => h.dispose())
  const files = h.endpoint({ nativeOpen })
  await h.ctx.inject(['desktopFiles'], () => {})
  return { ...h, files }
}

it('keeps files and directories inspectable without a desktop, without relaxing regular-file reads', async () => {
  const { files, scope, workspace: path } = await workspace(false)
  await mkdir(join(path, 'folder'))
  await writeFile(join(path, 'note.ts'), 'hello')
  const folder = { path: join(path, 'folder') }
  const note = { path: join(path, 'note.ts') }
  await expect(files.inspect(scope, folder, signal())).resolves.toMatchObject({ kind: 'directory', reveal: false, open: 'none' })
  await expect(files.inspect(scope, note, signal())).resolves.toMatchObject({ kind: 'file', bytes: 5, reveal: false, open: 'none' })
  await expect(files.stat(scope, folder, signal())).rejects.toMatchObject({ code: 'workspace-file/not-regular-file' })
  await expect(files.read(scope, note, {}, signal())).resolves.toMatchObject({ text: 'hello' })
})

it('preserves readable normalized paths and keeps unmapped files preview-only', async () => {
  const reveal = vi.spyOn(native, 'revealNativePath').mockResolvedValue(undefined)
  onTestFinished(() => { reveal.mockRestore() })
  const { files, scope, workspace: root, ctx } = await workspace()
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'README.md'), 'heading\nsecond line')
  const location = { path: `${root}/src/../README.md` }
  const page = await files.read(scope, location, { offset: 2 }, signal())
  expect(page.text).toBe('second line')
  await expect(files.inspect(scope, location, signal())).resolves.toMatchObject({
    kind: 'file', absolutePath: page.absolutePath, reveal: true, open: 'association',
  })
  const mapping = vi.spyOn(ctx.fs, 'processPathFromHostPath').mockReturnValue(undefined)
  onTestFinished(() => { mapping.mockRestore() })
  await expect(files.inspect(scope, location, signal())).resolves.toMatchObject({ kind: 'file', open: 'none', reveal: false })
  await expect(ctx.desktopFiles.open({ path: location.path, action: 'reveal' }, signal())).rejects.toThrow()
  expect(reveal).not.toHaveBeenCalled()
})

it.runIf(process.platform !== 'win32')('never turns a parent link or a link before .. into desktop authority', async () => {
  const reveal = vi.spyOn(native, 'revealNativePath').mockResolvedValue(undefined)
  onTestFinished(() => { reveal.mockRestore() })
  const { files, scope, ctx, workspace: root, outside } = await workspace()
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'info.md'), 'hello')
  await symlink(join(root, 'src'), join(root, 'alias'))
  const inside = { path: join(root, 'alias', 'info.md') }
  await expect(files.inspect(scope, inside, signal())).resolves.toMatchObject({ kind: 'file', open: 'none', reveal: false })
  await expect(ctx.desktopFiles.open({ ...inside, action: 'reveal' }, signal())).rejects.toThrow()
  await mkdir(join(outside, 'src'))
  await symlink(join(outside, 'src'), join(root, 'external'))
  await writeFile(join(outside, 'title.txt'), 'outside')
  await writeFile(join(root, 'title.txt'), 'inside')
  const escaped = { path: `${root}/external/../title.txt` }
  await expect(files.inspect(scope, escaped, signal())).rejects.toMatchObject({ code: 'workspace-file/permission-denied' })
  await expect(ctx.desktopFiles.open({ ...escaped, action: 'reveal' }, signal())).rejects.toThrow()
  expect(reveal).not.toHaveBeenCalled()
})

it('keeps relocatable objects and Mach-O libraries distinct from programs', async () => {
  const { files, scope, workspace: root } = await workspace()
  for (const [name, magic, type] of [
    ['native.o', 0xfeedfacf, 1], ['lib.dylib', 0xfeedfacf, 6], ['elf.o', 0x7f454c46, 1],
  ] as const) {
    const data = Buffer.alloc(64)
    data.writeUInt32BE(magic)
    if (magic === 0x7f454c46) {
      data[5] = 1
      data.writeUInt16LE(type, 16)
    } else data.writeUInt32BE(type, 12)
    const path = join(root, name)
    await writeFile(path, data)
    await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ kind: 'file', bytes: 64, open: 'association' })
  }
})

it('allows associations for universal libraries only when every Mach-O slice is non-executable', async () => {
  const { files, scope, workspace: root } = await workspace()
  const path = join(root, 'sample.dylib')
  for (const wide of [false, true]) {
    const data = Buffer.alloc(1536)
    data.writeUInt32BE(wide ? 0xcafebabf : 0xcafebabe)
    data.writeUInt32BE(2, 4)
    for (const [index, cpu] of [0x01000007, 0x0100000c].entries()) {
      const arch = 8 + index * (wide ? 32 : 20)
      const start = 512 * (index + 1)
      data.writeUInt32BE(cpu, arch)
      if (wide) {
        data.writeBigUInt64BE(BigInt(start), arch + 8)
        data.writeBigUInt64BE(512n, arch + 16)
      } else {
        data.writeUInt32BE(start, arch + 8)
        data.writeUInt32BE(512, arch + 12)
      }
      data.writeUInt32LE(0xfeedfacf, start)
      data.writeUInt32LE(cpu, start + 4)
      data.writeUInt32LE(6, start + 12)
    }
    await writeFile(path, data)
    await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ kind: 'file', open: 'association' })
    for (const first of [6, 2]) {
      data.writeUInt32LE(first, 512 + 12)
      data.writeUInt32LE(2, 1024 + 12)
      await writeFile(path, data)
      await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ kind: 'executable', open: 'none' })
    }
    data.writeUInt32LE(6, 512 + 12)
    await writeFile(path, data.subarray(0, 1024))
    await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ open: 'none' })
  }
})

it('recognizes extensionless and disguised native executables but preserves script previews', async () => {
  const { files, scope, workspace: root } = await workspace()
  await using binary = await open(process.execPath)
  const { buffer } = await binary.read(Buffer.alloc(4096))
  for (const name of ['no-extension', 'picture.png', 'installer.pkg', 'disk.dmg', 'fake.app']) {
    const path = join(root, name)
    await writeFile(path, buffer)
    await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({
      kind: 'executable', open: 'none', reveal: true, bytes: buffer.length,
    })
  }
  const path = join(root, 'run.sh')
  await writeFile(path, '#!/bin/sh\necho hello', { mode: 0o755 })
  await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ kind: 'file' })
  await expect(files.read(scope, { path }, {}, signal())).resolves.toMatchObject({ lines: 2 })
  const text = join(root, 'notes.txt')
  await writeFile(text, 'MZ is also a text prefix')
  await expect(files.inspect(scope, { path: text }, signal())).resolves.toMatchObject({ kind: 'file', open: 'association' })
})

it.runIf(process.platform === 'darwin')('inspects a real bundle without exposing its children or requiring optional details', async () => {
  const { files, scope, workspace: root } = await workspace()
  const path = '/System/Applications/Calculator.app'
  const quick = await files.inspect(scope, { path }, signal())
  expect(quick).toMatchObject({ absolutePath: path, kind: 'application', reveal: true, open: 'launch' })
  expect(quick.icon).toBeUndefined()
  const details = await files.inspect(scope, { path, details: true }, signal())
  expect(details.architecture).toMatch(/arm64|x86_64/u)
  expect(details.version).toBeTruthy()
  expect(details.icon).toMatch(/^data:image\/png;base64,/u)
  const executable = await files.inspect(scope, { path: '/usr/bin/true', details: true }, signal())
  expect(executable).toMatchObject({ kind: 'executable', open: 'none' })
  expect(executable.architecture).toMatch(/arm64|x86_64/u)
  const bundle = join(root, 'No details.app')
  const contents = join(bundle, 'Contents')
  await mkdir(join(contents, 'MacOS'), { recursive: true })
  await writeFile(join(contents, 'Info.plist'), '{ CFBundlePackageType = APPL; CFBundleExecutable = demo; }')
  await copyFile('/usr/bin/true', join(contents, 'MacOS', 'demo'))
  await expect(files.inspect(scope, { path: bundle, details: true }, signal())).resolves.toMatchObject({
    kind: 'application', reveal: true, open: 'launch',
  })
  const linked = join(root, 'Linked.app')
  await mkdir(linked)
  await symlink(contents, join(linked, 'Contents'))
  await expect(files.inspect(scope, { path: linked }, signal())).resolves.toMatchObject({ reveal: true, open: 'none' })
})

it.runIf(process.platform === 'darwin')('checks installation media headers and never treats a forged suffix as an association', async () => {
  const openPath = vi.spyOn(native, 'openNativeAssociatedPath').mockResolvedValue(undefined)
  onTestFinished(() => { openPath.mockRestore() })
  const { files, scope, workspace: root, ctx } = await workspace()
  const disk = Buffer.alloc(1024)
  disk.write('koly', 512)
  disk.writeUInt32BE(4, 516)
  disk.writeUInt32BE(512, 520)
  disk.writeBigUInt64BE(200n, 512 + 216)
  disk.writeBigUInt64BE(200n, 512 + 224)
  const archive = Buffer.alloc(128)
  archive.write('xar!')
  archive.writeUInt16BE(28, 4)
  archive.writeUInt16BE(1, 6)
  archive.writeBigUInt64BE(64n, 8)
  archive.writeBigUInt64BE(100n, 16)
  for (const [name, data, kind] of [['image.DMG', disk, 'diskImage'], ['setup.pkg', archive, 'installer']] as const) {
    const path = join(root, name)
    await writeFile(path, data)
    await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ kind, open: 'system', reveal: true })
    expect(openPath).not.toHaveBeenCalled()
    const lifetime = signal()
    await ctx.desktopFiles.open({ path, action: 'system' }, lifetime)
    expect(openPath).toHaveBeenCalledWith(await realpath(path), lifetime)
    openPath.mockClear()
    await writeFile(path, '#!/bin/sh\necho fake', { mode: 0o755 })
    await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ kind: 'file', open: 'none', reveal: true })
    await expect(ctx.desktopFiles.open({ path, action: 'system' }, lifetime)).rejects.toThrow()
    expect(openPath).not.toHaveBeenCalled()
  }
})

it.runIf(process.platform !== 'win32')('denies inaccessible, linked and remote targets before native handoff', async () => {
  const reveal = vi.spyOn(native, 'revealNativePath').mockResolvedValue(undefined)
  onTestFinished(() => { reveal.mockRestore() })
  const { files, ctx, scope, workspace: root, outside } = await workspace()
  const file = join(await realpath(outside), 'file')
  await writeFile(file, 'hidden')
  await symlink(file, join(root, 'link'))
  await symlink(outside, join(root, 'parent'))
  await chmod(file, 0)
  const paths = [join(root, 'parent', 'file'), join(root, 'link')]
  if (process.getuid?.() !== 0) paths.push(file)
  for (const path of paths) {
    await expect(files.inspect(scope, { path }, signal())).rejects.toMatchObject({ code: 'workspace-file/permission-denied' })
    await expect(ctx.desktopFiles.open({ path, action: 'reveal' }, signal())).rejects.toThrow()
  }
  await expect(files.inspect(scope, { path: join(root, 'missing') }, signal())).rejects.toMatchObject({ code: 'workspace-file/not-found' })
  const remote = { host: { kind: 'exec-host' as const, id: 'remote' }, rootDir: root }
  await expect(files.inspect({ ...scope, roots: [remote] }, { path: root, hostId: 'remote' }, signal()))
    .rejects.toMatchObject({ code: 'workspace-file/host-not-authorized' })
  expect(reveal).not.toHaveBeenCalled()
})

it.runIf(process.platform === 'darwin')('rejects an entry point swapped for a link while checking the application', async () => {
  const openPath = vi.spyOn(native, 'openNativeAssociatedPath').mockResolvedValue(undefined)
  onTestFinished(() => { vi.restoreAllMocks() })
  const { ctx, files, scope, workspace: root } = await workspace()
  const path = join(root, 'Race.app')
  const contents = join(path, 'Contents')
  const executable = join(contents, 'MacOS', 'demo')
  await mkdir(join(contents, 'MacOS'), { recursive: true })
  await writeFile(join(contents, 'Info.plist'), '{ CFBundlePackageType = APPL; CFBundleExecutable = demo; }')
  await copyFile('/usr/bin/true', executable)
  await expect(files.inspect(scope, { path }, signal())).resolves.toMatchObject({ open: 'launch' })
  const run = native.runNativeCommand
  vi.spyOn(native, 'runNativeCommand').mockImplementation(async (...args) => {
    const result = await run(...args)
    if (args[0] === '/usr/bin/file') {
      await unlink(executable)
      await symlink('/usr/bin/true', executable)
    }
    return result
  })
  await expect(ctx.desktopFiles.open({ path, action: 'launch' }, signal())).rejects.toThrow()
  expect(openPath).not.toHaveBeenCalled()
})

it('refuses a replacement made during the native adapter’s final handler lookup', async () => {
  const h = await openWorkspace('desktop-final-query-')
  onTestFinished(() => h.dispose())
  const path = join(h.workspace, 'note.txt')
  await writeFile(path, 'document')
  const editor = { id: '/Applications/Editor.app', name: 'Editor', default: true, icon: null }
  const commands: string[] = []
  const desktop = new DesktopFiles(h.ctx, { nativeOpen: true }, {
    fileApplications: async () => [editor],
    openFileApplication: (file, application, lifetime, options) => native.openNativeFileApplication(file, application, lifetime, {
      ...options, platform: 'darwin',
      run: async (command) => {
        commands.push(command)
        if (command === 'osascript') await writeFile(path, Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
        return { stdout: JSON.stringify([editor]), stderr: '' }
      },
    }),
  })
  await expect(desktop.open({ path, application: editor.id }, signal())).rejects.toThrow()
  expect(commands).toEqual(['osascript'])
})

it('rechecks content after a slow handler query and respects cancellation', async () => {
  const openWith = vi.spyOn(native, 'openNativeFileApplication').mockResolvedValue(undefined)
  const openPath = vi.spyOn(native, 'openNativeAssociatedPath').mockResolvedValue(undefined)
  onTestFinished(() => { vi.restoreAllMocks() })
  vi.spyOn(native, 'nativeFileApplications').mockImplementation(async (path) => {
    await writeFile(path, Buffer.from([0x7f, 0x45, 0x4c, 0x46]))
    return [{ id: '/Applications/Editor.app', name: 'Editor', default: true, icon: null }]
  })
  const { ctx, files, scope, workspace: root } = await workspace()
  const path = join(root, 'notes.txt')
  await writeFile(path, 'hello')
  await expect(files.inspect(scope, { path }, AbortSignal.abort())).rejects.toMatchObject({ code: 'gateway/cancelled' })
  await expect(ctx.desktopFiles.open({ path }, signal())).rejects.toThrow()
  expect(openWith).not.toHaveBeenCalled()
  expect(openPath).not.toHaveBeenCalled()
})

it.runIf(process.platform === 'darwin')('opens only after an explicit matching gesture and refuses both default and explicit execution', async () => {
  const handoff = vi.spyOn(native, 'openNativeAssociatedPath').mockResolvedValue(undefined)
  const reveal = vi.spyOn(native, 'revealNativePath').mockResolvedValue(undefined)
  const openWith = vi.spyOn(native, 'openNativeFileApplication').mockResolvedValue(undefined)
  const query = vi.spyOn(native, 'nativeFileApplications').mockResolvedValue([])
  onTestFinished(() => { vi.restoreAllMocks() })
  const { files, scope, ctx: { desktopFiles: desktop } } = await workspace()
  const path = '/System/Applications/Calculator.app'
  const lifetime = signal()
  await files.inspect(scope, { path }, lifetime)
  expect(await desktop.applications({ path }, lifetime)).toEqual([])
  await expect(desktop.open({ path }, lifetime)).rejects.toThrow()
  await expect(desktop.open({ path, action: 'system' }, lifetime)).rejects.toThrow()
  await expect(desktop.open({ path, action: 'launch', application: 'Terminal' }, lifetime)).rejects.toThrow()
  await desktop.open({ path, action: 'reveal' }, lifetime)
  expect(reveal).toHaveBeenCalledWith(path, lifetime)
  expect(handoff).not.toHaveBeenCalled()
  await desktop.open({ path, action: 'launch' }, lifetime)
  expect(handoff).toHaveBeenCalledWith(path, lifetime)
  for (const request of [{}, { action: 'launch' }, { action: 'system' }, { application: 'Terminal' }] as const) {
    await expect(desktop.open({ path: '/usr/bin/true', ...request }, lifetime)).rejects.toThrow()
  }
  expect(query).not.toHaveBeenCalled()
  expect(handoff).toHaveBeenCalledOnce()
  expect(openWith).not.toHaveBeenCalled()
})
