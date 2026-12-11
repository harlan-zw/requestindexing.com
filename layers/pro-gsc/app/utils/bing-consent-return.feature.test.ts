import type { BingConsentReturnLocation } from './bing-consent-return'
import { describe, expect, it, vi } from 'vitest'
import { completeBingConsentReturn, isBingConsentReturn } from './bing-consent-return'

const ATTEMPT = 'AAAAAAAAAAAAAAAAAAAAAA'

function returnTo(path: string, query: Record<string, string>): BingConsentReturnLocation {
  return { path, query: { ...query }, hash: '' }
}

function recorder() {
  const steps: string[] = []
  return {
    steps,
    ports: {
      replaceUrl: vi.fn((url: string) => {
        steps.push(`replace ${url}`)
      }),
      confirm: vi.fn(async (request: { attempt: string, handoff: string }) => {
        steps.push(`confirm ${request.attempt} ${request.handoff}`)
        return { bing: 'connected' as const }
      }),
    },
  }
}

describe('a partner Bing consent returning to Request Indexing (gscdump ADR-0049)', () => {
  // gscdump returns every consent to Integrations. The Bing page shows the same
  // card, so a hand-edited return there must finish the same way.
  it.each([
    ['/pro/dashboard/integrations', {}],
    ['/pro/dashboard/integrations', { team: '3' }],
    ['/pro/dashboard/webmaster-tools', {}],
  ])('drops the handoff from %s before posting it, then shows the outcome', async (path, kept) => {
    const { steps, ports } = recorder()
    const location = returnTo(path, { ...kept, bingAttempt: ATTEMPT, bing: 'confirm', handoff: 'h-123' })
    expect(isBingConsentReturn(location.query)).toBe(true)

    const next = await completeBingConsentReturn(location, ports)

    const cleanUrl = new URL(steps[0]!.replace('replace ', ''), 'https://requestindexing.com')
    expect(cleanUrl.pathname).toBe(path)
    expect(Object.fromEntries(cleanUrl.searchParams)).toEqual(kept)
    expect(steps).toEqual([steps[0], `confirm ${ATTEMPT} h-123`])
    expect(next).toEqual({ path, query: { ...kept, bing: 'connected' }, hash: '' })
  })

  it('passes a failed confirm through as the card\'s existing error state', async () => {
    const { ports } = recorder()
    ports.confirm.mockResolvedValueOnce({ bing: 'error', reason: 'access-denied' } as never)
    const next = await completeBingConsentReturn(returnTo('/pro/dashboard/integrations', { bing: 'confirm', bingAttempt: ATTEMPT, handoff: 'h' }), ports)
    expect(next.query).toEqual({ bing: 'error', reason: 'access-denied' })
  })

  it.each([
    ['no handoff', { bing: 'confirm', bingAttempt: ATTEMPT }],
    ['no attempt', { bing: 'confirm', handoff: 'h' }],
    ['a repeated handoff', { bing: 'confirm', bingAttempt: ATTEMPT, handoff: ['h', 'i'] as unknown as string }],
  ])('fails without a request when the return has %s', async (_label, query) => {
    const { ports } = recorder()
    const next = await completeBingConsentReturn(returnTo('/pro/dashboard/integrations', query), ports)
    expect(ports.confirm).not.toHaveBeenCalled()
    expect(ports.replaceUrl).toHaveBeenCalledWith('/pro/dashboard/integrations')
    expect(next.query).toEqual({ bing: 'error', reason: 'invalid-state' })
  })

  it('shows a request that got no answer as a failed connection', async () => {
    const { ports } = recorder()
    ports.confirm.mockRejectedValueOnce(new Error('network'))
    const next = await completeBingConsentReturn(returnTo('/pro/dashboard/integrations', { bing: 'confirm', bingAttempt: ATTEMPT, handoff: 'h' }), ports)
    expect(next.query).toEqual({ bing: 'error', reason: 'oauth-failed' })
  })

  it('leaves the earlier `?bing=` outcomes to the card', () => {
    expect(isBingConsentReturn({ bing: 'connected' })).toBe(false)
    expect(isBingConsentReturn({ bing: 'error', reason: 'access-denied' })).toBe(false)
    expect(isBingConsentReturn({})).toBe(false)
  })
})
