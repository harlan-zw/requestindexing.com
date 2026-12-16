import type createCloudflareKvCacheDriver from '@harlan-zw/nuxt-cloudflare/storage'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { configureNitroCloudflare } from '@harlan-zw/nuxt-cloudflare'
import { loadOptions } from 'nitro/builder'
import { expect, it, vi } from 'vitest'

it('keeps cache expiry without deprecated Nitro storage configuration', async () => {
  await mkdir(fileURLToPath(new URL('../.cache/', import.meta.url)), { recursive: true })
  const rootDir = await mkdtemp(fileURLToPath(new URL('../.cache/kv-native-', import.meta.url)))
  const stderr = vi.spyOn(process.stderr, 'write')
  const put = vi.fn(async () => undefined)
  vi.stubGlobal('CACHE', { get: vi.fn(), put, delete: vi.fn() })
  try {
    // Use the same unstorage version that Nuxt gives its Nitro 3 builder.
    const nuxtRequire = createRequire(import.meta.resolve('nuxt/package.json'))
    const nitroRequire = createRequire(nuxtRequire.resolve('@nuxt/nitro-server/package.json'))
    const config = {
      rootDir,
      preset: 'cloudflare-module',
      compatibilityDate: '2026-09-26' as const,
      deps: { paths: { unstorage: nitroRequire.resolve('unstorage') } },
    }
    configureNitroCloudflare(config, { kvCache: { binding: 'CACHE', defaultTtl: 600 } }, { nitroVersion: 3, supportsKV: true, rootDir })
    const options = await loadOptions(config, { dotenv: false })
    const { driver, ...driverOptions } = options.kv.cache!
    // Load the configured driver as Nitro does, through its public entrypoint.
    const { default: createDriver } = nitroRequire(String(driver)) as { default: (options: typeof driverOptions) => ReturnType<typeof createCloudflareKvCacheDriver> }
    const cache = createDriver(driverOptions)
    await cache.setItem!('result', 'cached response', {})
    expect(put).toHaveBeenCalledWith('result', 'cached response', expect.objectContaining({ expirationTtl: 600 }))
    expect(stderr.mock.calls.map(([message]) => String(message)).join('')).not.toContain('"storage" option is deprecated')
  }
  finally {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await rm(rootDir, { recursive: true, force: true })
  }
})
