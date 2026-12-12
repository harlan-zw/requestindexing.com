import { afterEach, describe, expect, it } from 'vitest'
import {
  clearClientErrors,
  formatClientErrorValue,
  getRecentClientErrors,
  pushClientError,
  sanitizeClientDiagnosticText,
  stripDiagnosticUrl,
} from './client-error-buffer'

afterEach(() => {
  clearClientErrors()
})

describe('client error buffer', () => {
  it('formats, normalizes whitespace, and truncates entries at 500 characters', () => {
    pushClientError('console', 'Line 1\n   Line 2\tLine 3')
    pushClientError('api', 'x'.repeat(600))
    const entries = getRecentClientErrors()
    expect(entries).toHaveLength(2)
    expect(entries[0]).toBe('[console] Line 1 Line 2 Line 3')
    expect(entries[1]).toHaveLength(500)
    expect(entries[1]?.startsWith('[api] ')).toBe(true)
  })

  it('skips consecutive duplicates while keeping non-consecutive repeats', () => {
    pushClientError('error', 'Network error')
    pushClientError('error', 'Network error')
    pushClientError('api', '500 /api/pro/sites')
    pushClientError('error', 'Network error')
    expect(getRecentClientErrors()).toEqual([
      '[error] Network error',
      '[api] 500 /api/pro/sites',
      '[error] Network error',
    ])
  })

  it('keeps only the latest 20 entries and returns a defensive copy', () => {
    for (let i = 1; i <= 25; i++)
      pushClientError('console', `err-${i}`)

    const snapshot = getRecentClientErrors()
    expect(snapshot).toHaveLength(20)
    expect(snapshot[0]).toBe('[console] err-6')
    expect(snapshot[19]).toBe('[console] err-25')

    snapshot.push('mutated')
    expect(getRecentClientErrors()).toHaveLength(20)
  })
})

describe('sanitizeClientDiagnosticText', () => {
  it.each([
    [
      'strips http(s) URL query strings, fragments, and embedded credentials',
      'GET https://alice:secret@requestindexing.com/pro/sites?token=abc123&code=xyz#access_token=topsecret failed',
      'GET https://requestindexing.com/pro/sites failed',
    ],
    [
      'strips query strings and fragments from relative paths',
      '500 /api/pro/sites?api_key=secret123#section (req-9)',
      '500 /api/pro/sites (req-9)',
    ],
    [
      'redacts Bearer and Basic authorization schemes',
      'Auth failed: Bearer super-secret-token and Basic dXNlcjpwYXNz',
      'Auth failed: Bearer [redacted] and Basic [redacted]',
    ],
    [
      'redacts JWT tokens',
      'Rejected eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
      'Rejected [redacted]',
    ],
    [
      'redacts gsc_, nsp_, sk_, and ghp_ prefixed tokens',
      'Keys gsc_live_123456 nsp_prod_abcdef sk_live_51ABC123 ghp_9876543210abcdef leaked',
      'Keys [redacted] [redacted] [redacted] [redacted] leaked',
    ],
    [
      'redacts secret key=value and key:value pairs',
      'token=abc secret: "my pass" password=hunter2 passwd: p1 api_key=k1 api-key: k2 access_token=at1 refresh_token=rt1 cookie: sid=123; csrf=456 authorization: Bearer xyz',
      'token=[redacted] secret: [redacted] password=[redacted] passwd: [redacted] api_key=[redacted] api-key: [redacted] access_token=[redacted] refresh_token=[redacted] cookie: [redacted] authorization: [redacted]',
    ],
    [
      'redacts email addresses including at sentence end',
      'Account alice.smith+tag@sub.example.com failed to sync for bob@company.co.uk.',
      'Account [redacted] failed to sync for [redacted].',
    ],
  ])('%s', (_label, input, expected) => {
    const once = sanitizeClientDiagnosticText(input)
    expect(once).toBe(expected)
    expect(sanitizeClientDiagnosticText(once)).toBe(once)
  })

  it('strips query and fragment from diagnostic URLs without altering clean paths', () => {
    expect(stripDiagnosticUrl('https://requestindexing.com/assets/app.js?token=abc#L10')).toBe('https://requestindexing.com/assets/app.js')
    expect(stripDiagnosticUrl('/api/pro/sites?site=1&token=abc#top')).toBe('/api/pro/sites')
    expect(stripDiagnosticUrl('https://requestindexing.com/assets/app.js')).toBe('https://requestindexing.com/assets/app.js')
  })
})

describe('formatClientErrorValue', () => {
  it('extracts only allowlisted fields from Error and plain objects and drops arbitrary properties', () => {
    const richError = Object.assign(new TypeError('Failed for alice@example.com on https://requestindexing.com/pro?token=secret'), {
      statusCode: 502,
      code: 'UPSTREAM_FAIL',
      headers: { authorization: 'Bearer raw-secret' },
      secretPayload: 'do-not-serialize',
    })
    expect(formatClientErrorValue(richError)).toBe(
      'TypeError (502, UPSTREAM_FAIL): Failed for [redacted] on https://requestindexing.com/pro',
    )

    const objectError = {
      status: 403,
      code: 'FORBIDDEN',
      message: 'Rejected token=abc123',
      cookie: 'sid=supersecret',
      user: { email: 'private@example.com', password: 'secret' },
    }
    const formatted = formatClientErrorValue(objectError)
    expect(formatted).toBe('403 FORBIDDEN: Rejected token=[redacted]')
    expect(formatted).not.toContain('supersecret')
    expect(formatted).not.toContain('private@example.com')
  })

  it('returns empty string and skips buffer writes for objects with no allowlisted fields', () => {
    pushClientError('console', { secret: 'gsc_secret1234', privateData: 'keep-out' })
    expect(getRecentClientErrors()).toEqual([])
  })

  it('handles objects with throwing getters without throwing', () => {
    const hostile = {}
    Object.defineProperty(hostile, 'message', {
      get() {
        throw new Error('getter exploded')
      },
    })
    Object.defineProperty(hostile, 'name', {
      get() {
        throw new Error('name exploded')
      },
    })
    expect(formatClientErrorValue(hostile)).toBe('')
  })
})
