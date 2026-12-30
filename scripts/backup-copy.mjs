import { execFileSync, spawnSync } from 'node:child_process'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const helper = fileURLToPath(new URL('./backup-copy.py', import.meta.url))
const options = { env: {}, timeout: 120_000, stdio: 'pipe' }

export function copyRoot(source, dest, basis, databases = []) {
  const root = lstatSync(source)
  if (!root.isDirectory()) throw Error('备份源不是目录')
  mkdirSync(dest, { mode: 0o700 })
  // Node's COPYFILE_FICLONE_FORCE returns ENOSYS on Darwin. Avoid invoking
  // the python3 installer stub on a Mac without Command Line Tools.
  // Selection precedes the owner's quit prompt. Don't trust an intervening
  // redirect, even if the last component still looks like a real directory.
  const prior = basis && realpathSync(dirname(basis)) === dirname(basis)
    ? lstatSync(basis, { throwIfNoEntry: false }) : undefined
  if (prior?.isDirectory() && (prior.dev !== root.dev || prior.ino !== root.ino) &&
      process.platform === 'darwin' && spawnSync('/usr/bin/xcode-select', ['-p'], options).status === 0) {
    try {
      const result = execFileSync('/usr/bin/python3', ['-IBS', helper, source, dest, basis], {
        ...options, input: databases.join('\0'),
      })
      return { reusedBytes: Number(result) }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  execFileSync('/bin/cp', ['-Rp', `${source}/.`, dest], options)
  return { reusedBytes: 0 }
}
