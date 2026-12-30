import { spawnSync } from 'node:child_process'

function systemProxy() {
  if (process.platform !== 'darwin') return ''
  const result = spawnSync('/usr/sbin/scutil', ['--proxy'], { env: {}, encoding: 'utf8', timeout: 2000 })
  return result.status === 0 ? result.stdout : ''
}

function localProxy(settings, scheme) {
  const read = key => settings.match(new RegExp(`^  ${scheme}${key} : (\\S+)$`, 'm'))?.[1]
  const host = read('Proxy')
  const port = read('Port')
  if (read('Enable') !== '1' || !['localhost', '127.0.0.1', '::1', '[::1]'].includes(host) ||
      !/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return
  return `http://${host === '::1' ? '[::1]' : host}:${port}`
}

// Keep credentials out of dependency scripts, diagnostics and packaging journals.
function proxyOrigin(value) {
  if (!value) return
  const url = URL.parse(value)
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      url.pathname !== '/' || url.search || url.hash) throw Error('Expected an HTTP(S) proxy origin without credentials')
  return url.origin
}

export function downloadEnvironment(env = process.env, readSystem = systemProxy) {
  const http = env.http_proxy ?? env.HTTP_PROXY
  const https = env.https_proxy ?? env.HTTPS_PROXY
  const all = env.all_proxy ?? env.ALL_PROXY
  const settings = http === undefined && https === undefined && all === undefined ? readSystem() : ''
  const exceptions = settings.match(/^  ExceptionsList : <array> \{([^}]*)\}/m)?.[1] ?? ''
  const bypass = env.no_proxy ?? env.NO_PROXY ?? [...exceptions.matchAll(/^\s*\d+ : ([\w.*:/-]+)$/gm)]
    .map(match => match[1].replace(/^\*\./, '.')).join(',')
  // pnpm 11 matches domain labels literally, including a standalone '*'.
  if (bypass.split(',').some(entry => entry.trim() === '*')) return { NO_PROXY: '*', no_proxy: '*' }
  const httpProxy = proxyOrigin(http ?? all ?? localProxy(settings, 'HTTP'))
  const httpsProxy = proxyOrigin(https ?? all ?? http ?? localProxy(settings, 'HTTPS'))
  return {
    ...(httpProxy && { HTTP_PROXY: httpProxy, http_proxy: httpProxy }),
    // pnpm otherwise prefers HTTPS_PROXY even for plain HTTP downloads.
    ...(httpProxy && httpsProxy && httpProxy !== httpsProxy && { pnpm_config_http_proxy: httpProxy }),
    ...(httpsProxy && { HTTPS_PROXY: httpsProxy, https_proxy: httpsProxy }),
    ...(bypass && { NO_PROXY: bypass, no_proxy: bypass }),
    ...((httpProxy || httpsProxy) && { NODE_USE_ENV_PROXY: '1' }),
  }
}

// Desktop smoke checks send their authentication cookie to a local Host.
export function packagingDownloads(downloads) {
  if (!downloads.NODE_USE_ENV_PROXY) return downloads
  const bypass = [downloads.NO_PROXY, 'localhost', '127.0.0.1', '::1', '[::1]'].filter(Boolean).join(',')
  return { ...downloads, NO_PROXY: bypass, no_proxy: bypass }
}
