import { execFileSync } from 'node:child_process'
import { userInfo } from 'node:os'
import { join } from 'node:path'

// Never select the trust store via a packaging environment variable or PATH.
export const home = userInfo().homedir
export const security = '/usr/bin/security'
export const keychain = join(home, 'Library/Keychains/login.keychain-db')
export const item = account => ['-s', 'olumi.local.release.v1', '-a', account]
export function pin(account) {
  return execFileSync(security, ['find-generic-password', ...item(account), '-w', keychain], {
    encoding: 'utf8', env: { HOME: home }, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}
