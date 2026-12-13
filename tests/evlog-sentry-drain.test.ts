import { mockEvent } from 'h3'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { logError, logWarn } from '../shared/logging'

const fingerprint = vi.hoisted(() => vi.fn())
const processor = vi.hoisted(() => vi.fn())
const { captureException, captureMessage, setLevel } = vi.hoisted(() => ({
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  setLevel: vi.fn(),
}))

vi.mock('@sentry/cloudflare', () => ({
  captureException,
  captureMessage,
  withScope: (fn: (scope: Record<string, unknown>) => void) => fn({
    addEventProcessor: processor,
    setTag: vi.fn(),
    setContext: vi.fn(),
    setFingerprint: fingerprint,
    setLevel,
  }),
}))

vi.spyOn(console, 'warn').mockImplementation(() => {})
vi.spyOn(console, 'error').mockImplementation(() => {})

beforeAll(async () => {
  vi.stubGlobal('defineNitroPlugin', (fn: () => void) => fn())
  await import('../layers/pro-saas/server/plugins/evlog-sentry-drain')
})

beforeEach(() => {
  fingerprint.mockClear()
  processor.mockClear()
  captureException.mockClear()
  captureMessage.mockClear()
  setLevel.mockClear()
})

describe('evlog Sentry drain level', () => {
  it('discards request details automatically attached to a Google report', async () => {
    const path = '/auth/integrations/gsc/callback'
    const event = mockEvent(`https://request.test${path}?code=private&state=private`)
    const values = vi.fn()
    vi.stubGlobal('useEvent', () => event)
    vi.stubGlobal('useDrizzle', () => ({ insert: () => ({ values }) }))
    await import('../layers/pro-saas/server/plugins/evlog-d1-drain')
    logError('google.gsc_connection_failed', null, { reason: 'provider' })
    expect(values).toHaveBeenCalledWith(expect.objectContaining({ path }))
    expect(processor).toHaveBeenCalledOnce()
    const sent = processor.mock.calls[0]![0]({ message: 'Google connection failed', request: { url: event.path }, breadcrumbs: [{ message: 'private' }] })
    expect(sent.message).toBe('Google connection failed')
    expect(JSON.stringify(sent)).not.toContain('private')
  })

  it('separates Google failures before Sentry deduplicates consecutive messages', () => {
    logError('google.gsc_connection_failed', null, { reason: 'provider' })
    logError('google.gsc_connection_failed', null, { reason: 'engine' })
    expect(fingerprint.mock.calls).toEqual([
      [['google.gsc_connection_failed', 'provider']],
      [['google.gsc_connection_failed', 'engine']],
    ])
  })

  it('reports a warn entry carrying an error at warning level', () => {
    logWarn('gscdump.proxy.failed', new Error('Database not provisioned'), { stage: 'settings.get' })

    expect(captureException).toHaveBeenCalledTimes(1)
    expect(setLevel).toHaveBeenCalledWith('warning')
    expect(setLevel).not.toHaveBeenCalledWith('error')
  })

  it('reports an error entry carrying an error at error level', () => {
    logError('gscdump.proxy.failed', new Error('boom'))

    expect(captureException).toHaveBeenCalledTimes(1)
    expect(setLevel).toHaveBeenCalledWith('error')
  })
})
