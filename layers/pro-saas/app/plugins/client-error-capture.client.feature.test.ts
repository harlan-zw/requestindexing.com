import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearClientErrors, getRecentClientErrors } from '../utils/client-error-buffer'
import plugin from './client-error-capture.client'

vi.mock('nuxt/app', () => ({
  defineNuxtPlugin: (setup: () => void) => setup,
}))

const originalConsoleError = console.error
const registeredListeners: Array<{ type: string, listener: EventListenerOrEventListenerObject }> = []
const originalAddEventListener = window.addEventListener.bind(window)

function installPlugin() {
  vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
    registeredListeners.push({ type, listener })
    return originalAddEventListener(type, listener, options)
  })
  ;(plugin as unknown as () => void)()
}

afterEach(() => {
  console.error = originalConsoleError
  for (const { type, listener } of registeredListeners.splice(0))
    window.removeEventListener(type, listener)
  vi.restoreAllMocks()
  clearClientErrors()
})

describe('client-error-capture plugin', () => {
  it('always forwards to the original console.error even when an argument throws on access', () => {
    const spy = vi.fn()
    console.error = spy
    installPlugin()

    const throwingGetter = {}
    Object.defineProperty(throwingGetter, 'message', {
      get() {
        throw new Error('getter boom')
      },
    })
    const { proxy: revokedProxy, revoke } = Proxy.revocable({}, {})
    revoke()

    console.error(throwingGetter, 'extra')
    console.error(revokedProxy)

    expect(spy).toHaveBeenCalledTimes(2)
    expect(spy.mock.calls[0]).toEqual([throwingGetter, 'extra'])
    expect(spy.mock.calls[1]?.[0]).toBe(revokedProxy)
  })

  it('captures only the primary Error or first argument and ignores trailing raw objects', () => {
    const spy = vi.fn()
    console.error = spy
    installPlugin()

    const err = new Error('Fetch failed for https://requestindexing.com/api?token=secret')
    const trailingObject = {
      token: 'gsc_live_secret123',
      user: { email: 'alice@example.com' },
      rawState: 'do-not-capture',
    }
    console.error('Request context', err, trailingObject)
    console.error('Plain failure', trailingObject)

    expect(spy).toHaveBeenCalledTimes(2)
    expect(getRecentClientErrors()).toEqual([
      '[console] Error: Fetch failed for https://requestindexing.com/api',
      '[console] Plain failure',
    ])
  })

  it('strips query strings and fragments from window error filenames and sanitizes unhandled rejections', () => {
    installPlugin()

    window.dispatchEvent(new ErrorEvent('error', {
      message: 'Uncaught ReferenceError: foo for alice@example.com',
      filename: 'https://requestindexing.com/assets/chunk.js?token=abc123#line',
      lineno: 42,
      colno: 7,
    }))

    const rejectionEvent = new Event('unhandledrejection') as PromiseRejectionEvent
    Object.defineProperty(rejectionEvent, 'reason', {
      value: {
        statusCode: 401,
        message: 'Unauthorized Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig123',
        cookie: 'sid=private-cookie',
      },
    })
    window.dispatchEvent(rejectionEvent)

    expect(getRecentClientErrors()).toEqual([
      '[error] Uncaught ReferenceError: foo for [redacted] (https://requestindexing.com/assets/chunk.js:42:7)',
      '[promise] 401: Unauthorized Bearer [redacted]',
    ])
  })
})
