// A signed `user.allowance.notice` delivery, end to end through the receiver's
// exported core: verify, parse, dedupe by delivery id, then one email.
import type { EmailMessage } from './gscdump-webhook-receiver'
import { describe, expect, it } from 'vitest'
import { deliverAllowanceNotice, deliverSiteAuthFailedNotice, receiveGscdumpDelivery } from './gscdump-webhook-receiver'

const SECRET = 'whsec_test_secret'

// gscdump.com signs the exact body bytes: `sha256=` and a hex HMAC-SHA256.
async function signLikeGscdump(payload: string, secret: string): Promise<string> {
  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload))
  return `sha256=${Array.from(new Uint8Array(signature)).map(b => b.toString(16).padStart(2, '0')).join('')}`
}

function allowanceNotice(overrides: Record<string, unknown> = {}) {
  return {
    contractVersion: '2026-05-11',
    deliveryId: 'whd_22222222-2222-4222-8222-222222222222',
    event: 'user.allowance.notice',
    partnerId: 'p_pQ08s6DcmQomMD',
    userId: 'u_ada',
    externalUserId: null,
    lifecycleRevision: 1,
    occurredAt: '2026-10-20T00:00:00.000Z',
    data: { userId: 'u_ada', meter: 'sites', threshold: 100, used: 3, allowance: 3, period: '2026-10' },
    ...overrides,
  }
}

function memoryClaims() {
  const claimed = new Set<string>()
  return {
    claim: async (deliveryId: string) => {
      if (claimed.has(deliveryId))
        return false
      claimed.add(deliveryId)
      return true
    },
    release: async (deliveryId: string) => {
      claimed.delete(deliveryId)
    },
  }
}

describe('receiveGscdumpDelivery', () => {
  it('accepts a signed allowance notice with typed data', async () => {
    const raw = JSON.stringify(allowanceNotice())

    const receipt = await receiveGscdumpDelivery({ raw, signature: await signLikeGscdump(raw, SECRET), secret: SECRET }, memoryClaims())

    expect(receipt._tag).toBe('Accepted')
    if (receipt._tag === 'Accepted' && receipt.envelope.event === 'user.allowance.notice')
      expect(receipt.envelope.data).toEqual({ userId: 'u_ada', meter: 'sites', threshold: 100, used: 3, allowance: 3, period: '2026-10' })
  })

  it('answers a retried delivery id as a duplicate', async () => {
    const raw = JSON.stringify(allowanceNotice())
    const signature = await signLikeGscdump(raw, SECRET)
    const claims = memoryClaims()

    await receiveGscdumpDelivery({ raw, signature, secret: SECRET }, claims)
    const retry = await receiveGscdumpDelivery({ raw, signature, secret: SECRET }, claims)

    expect(retry).toEqual({ _tag: 'Duplicate', deliveryId: 'whd_22222222-2222-4222-8222-222222222222' })
  })

  it('rejects a body changed after signing', async () => {
    const signature = await signLikeGscdump(JSON.stringify(allowanceNotice()), SECRET)
    const tampered = JSON.stringify(allowanceNotice({ data: { userId: 'u_mallory', meter: 'sites', threshold: 100, used: 3, allowance: 3, period: '2026-10' } }))

    const receipt = await receiveGscdumpDelivery({ raw: tampered, signature, secret: SECRET }, memoryClaims())

    expect(receipt).toEqual({ _tag: 'InvalidSignature' })
  })

  it('rejects a signed notice whose data breaks the contract, without claiming it', async () => {
    const raw = JSON.stringify(allowanceNotice({ data: { userId: 'u_ada', meter: 'sites', threshold: 50, used: 1, allowance: 3, period: '2026-10' } }))
    const claims = memoryClaims()

    const receipt = await receiveGscdumpDelivery({ raw, signature: await signLikeGscdump(raw, SECRET), secret: SECRET }, claims)

    expect(receipt._tag).toBe('Malformed')
    expect(await claims.claim('whd_22222222-2222-4222-8222-222222222222')).toBe(true)
  })
})

describe('deliverAllowanceNotice', () => {
  it('sends one Request Indexing email to the account gscdump named', async () => {
    const sent: EmailMessage[] = []

    const outcome = await deliverAllowanceNotice(
      { userId: 'u_ada', meter: 'sites', threshold: 100, used: 3, allowance: 3, period: '2026-10' },
      {
        findRecipient: async gscdumpUserId => gscdumpUserId === 'u_ada' ? { email: 'ada@example.test' } : null,
        send: async (message) => {
          sent.push(message)
          return { _tag: 'Sent' }
        },
        manageSitesUrl: 'https://requestindexing.com/pro/dashboard/sites',
      },
    )

    expect(outcome).toEqual({ _tag: 'Sent' })
    expect(sent).toEqual([{
      to: 'ada@example.test',
      subject: 'Your Request Indexing account reached its Free allowance',
      textBody: 'You have connected all 3 Sites in your Free allowance. Remove a Site to connect another.\n\nManage your Sites: https://requestindexing.com/pro/dashboard/sites\n\nRequest Indexing\n',
    }])
  })

  it('sends nothing for a gscdump user this app does not know', async () => {
    const sent: EmailMessage[] = []

    const outcome = await deliverAllowanceNotice(
      { userId: 'u_stranger', meter: 'url_inspections', threshold: 80, used: 4_000, allowance: 5_000, period: '2026-10' },
      {
        findRecipient: async () => null,
        send: async (message) => {
          sent.push(message)
          return { _tag: 'Sent' }
        },
        manageSitesUrl: 'https://requestindexing.com/pro/dashboard/sites',
      },
    )

    expect(outcome).toEqual({ _tag: 'UnknownUser' })
    expect(sent).toEqual([])
  })

  it('reports a send the mailer skipped as skipped, never as sent', async () => {
    const outcome = await deliverAllowanceNotice(
      { userId: 'u_ada', meter: 'sites', threshold: 100, used: 3, allowance: 3, period: '2026-10' },
      {
        findRecipient: async () => ({ email: 'ada@example.test' }),
        send: async () => ({ _tag: 'Skipped', reason: 'dev' }),
        manageSitesUrl: 'https://requestindexing.com/pro/dashboard/sites',
      },
    )

    expect(outcome).toEqual({ _tag: 'Skipped', reason: 'dev' })
  })
})

describe('deliverSiteAuthFailedNotice', () => {
  function memoryDedupe() {
    const seen = new Map<string, string>()
    return {
      seen,
      hasSent: async (key: string) => seen.has(key),
      markSent: async (key: string, sentAt: string) => {
        seen.set(key, sentAt)
      },
    }
  }

  it.each([
    { data: { cause: 'unverified_property' }, title: 'Search Console property not verified', action: 'Verify the property in Search Console, or ask an owner for access.' },
    { data: { cause: 'access_revoked' }, title: 'Search Console access lost', action: 'Restore access in Search Console, or reconnect Google.' },
    { data: {}, title: 'Search Console access lost', action: 'Check your property access in Search Console' },
    { data: { cause: 'other' }, title: 'Search Console access lost', action: 'Check your property access in Search Console' },
  ])('sends one recovery notice per user and Site for $data', async ({ data, title, action }) => {
    const sent: EmailMessage[] = []
    const dedupe = memoryDedupe()
    const deps = {
      findRecipient: async (gscdumpUserId: string) => gscdumpUserId === 'u_ada' ? { userId: 7, email: 'ada@example.test' } : null,
      findSiteLabel: async () => 'alpha.example',
      dedupe,
      send: async (message: EmailMessage) => {
        sent.push(message)
        return { _tag: 'Sent' as const }
      },
      integrationsUrl: 'https://requestindexing.com/pro/dashboard/integrations',
      now: new Date('2026-11-01T00:00:00.000Z'),
    }

    const first = await deliverSiteAuthFailedNotice({ userId: 'u_ada', siteId: 's_alpha', data: { reason: 'permission_denied', ...data } }, deps)
    const second = await deliverSiteAuthFailedNotice({ userId: 'u_ada', siteId: 's_alpha', data: {} }, deps)

    expect(first).toEqual({ _tag: 'Sent' })
    expect(second).toEqual({ _tag: 'Deduped' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      to: 'ada@example.test',
      subject: `${title} for alpha.example`,
    })
    expect(sent[0]!.textBody).toContain(action)
    if (data.cause === 'unverified_property')
      expect(sent[0]!.textBody).not.toMatch(/reconnect/i)

    expect(sent[0]!.textBody).toContain('https://requestindexing.com/pro/dashboard/integrations')
    expect(dedupe.seen.has('site-auth-failed:7:s_alpha')).toBe(true)
  })

  it('does not record the dedupe key when the mailer skips or is not configured', async () => {
    const dedupe = memoryDedupe()

    const outcome = await deliverSiteAuthFailedNotice(
      { userId: 'u_ada', siteId: 's_alpha', data: { siteUrl: 'https://alpha.example/' } },
      {
        findRecipient: async () => ({ userId: 7, email: 'ada@example.test' }),
        findSiteLabel: async () => null,
        dedupe,
        send: async () => ({ _tag: 'Skipped', reason: 'dev' }),
        integrationsUrl: 'https://requestindexing.com/pro/dashboard/integrations',
      },
    )

    expect(outcome).toEqual({ _tag: 'Skipped', reason: 'dev' })
    expect(dedupe.seen.size).toBe(0)
  })

  it('skips when the delivery has no siteId or unknown user', async () => {
    const dedupe = memoryDedupe()
    const baseDeps = {
      findRecipient: async () => null,
      findSiteLabel: async () => null,
      dedupe,
      send: async () => ({ _tag: 'Sent' as const }),
      integrationsUrl: 'https://requestindexing.com/pro/dashboard/integrations',
    }

    expect(await deliverSiteAuthFailedNotice({ userId: 'u_ada', siteId: undefined, data: {} }, baseDeps)).toEqual({ _tag: 'MissingSiteId' })
    expect(await deliverSiteAuthFailedNotice({ userId: 'u_missing', siteId: 's_alpha', data: {} }, baseDeps)).toEqual({ _tag: 'UnknownUser' })
  })
})
