import { IncomingMessage } from 'node:http'
import { Socket } from 'node:net'
import { createError } from 'h3'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockRequestEvent } from '../../../../tests/support/mock-request-event'
import { requireAdminOrApiKey, timingSafeSecretEqual } from './admin'

beforeEach(() => {
  vi.stubGlobal('createError', createError)
  vi.stubGlobal('getUserSession', vi.fn(async () => ({})))
  vi.stubGlobal('useRuntimeConfig', vi.fn(() => ({ adminApiKey: 'test-admin-secret-key-0123456789' })))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function makeEvent(headers: Record<string, string> = {}) {
  const request = new IncomingMessage(new Socket())
  request.method = 'GET'
  request.url = '/api/admin/users/2/overserve'
  request.headers = { host: 'requestindexing.com', ...headers }
  return mockRequestEvent(request)
}

describe('timingSafeSecretEqual', () => {
  it('matches identical non-empty secrets and rejects empty or mismatched values', () => {
    expect(timingSafeSecretEqual('secret-abc', 'secret-abc')).toBe(true)
    expect(timingSafeSecretEqual('secret-abc', 'secret-abd')).toBe(false)
    expect(timingSafeSecretEqual('secret-abc', 'secret-ab')).toBe(false)
    expect(timingSafeSecretEqual('', '')).toBe(false)
    expect(timingSafeSecretEqual('secret-abc', '')).toBe(false)
    expect(timingSafeSecretEqual('', 'secret-abc')).toBe(false)
  })
})

describe('requireAdminOrApiKey', () => {
  it('returns 401 when unauthenticated with no session and no API key', async () => {
    await expect(requireAdminOrApiKey(makeEvent())).rejects.toMatchObject({ statusCode: 401 })
  })

  it('returns 401 when x-admin-api-key is invalid or server key is unset', async () => {
    await expect(requireAdminOrApiKey(makeEvent({ 'x-admin-api-key': 'wrong-key' }))).rejects.toMatchObject({ statusCode: 401 })

    vi.stubGlobal('useRuntimeConfig', vi.fn(() => ({ adminApiKey: '' })))
    await expect(requireAdminOrApiKey(makeEvent({ 'x-admin-api-key': '' }))).rejects.toMatchObject({ statusCode: 401 })
    await expect(requireAdminOrApiKey(makeEvent({ 'x-admin-api-key': 'test-admin-secret-key-0123456789' }))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('returns 403 for a signed-in non-admin user', async () => {
    vi.stubGlobal('getUserSession', vi.fn(async () => ({ user: { id: 2, email: 'ada@example.test' } })))
    await expect(requireAdminOrApiKey(makeEvent())).rejects.toMatchObject({ statusCode: 403 })
  })

  it('returns 403 when an active read-only adminView session is present, even with a valid x-admin-api-key', async () => {
    vi.stubGlobal('getUserSession', vi.fn(async () => ({
      user: { id: 2, email: 'ada@example.test' },
      secure: {
        adminView: {
          actor: 'admin-api-key',
          targetUserId: 2,
          expiresAt: Date.now() + 60_000,
        },
      },
    })))

    await expect(requireAdminOrApiKey(makeEvent({
      'x-admin-api-key': 'test-admin-secret-key-0123456789',
    }))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('authenticates a valid x-admin-api-key header without a browser session', async () => {
    await expect(requireAdminOrApiKey(makeEvent({
      'x-admin-api-key': 'test-admin-secret-key-0123456789',
    }))).resolves.toEqual({
      _tag: 'ApiKey',
      actor: 'admin-api-key',
    })
  })

  it('authenticates a signed-in admin session', async () => {
    vi.stubGlobal('useDrizzle', () => ({ query: { users: { findFirst: async () => ({ userId: 1, publicId: 'u_admin' }) } } }))
    vi.stubGlobal('getUserSession', vi.fn(async () => ({ user: { id: 1, email: 'harlan@harlanzw.com' }, secure: { accountPublicId: 'u_admin' } })))
    await expect(requireAdminOrApiKey(makeEvent())).resolves.toEqual({
      _tag: 'Session',
      userId: 1,
      email: 'harlan@harlanzw.com',
    })
  })
})
