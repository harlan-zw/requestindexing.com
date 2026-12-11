import { mockEvent } from 'nitro/h3'
import { describe, expect, it } from 'vitest'
import referrer from './bing-consent-referrer'

function policyFor(url: string): string | null {
  const event = mockEvent(url)
  ;(referrer as unknown as (event: unknown) => unknown)(event)
  return event.res.headers.get('referrer-policy')
}

// gscdump ADR-0049: the page a consent returns to holds a one-time handoff in
// its URL until the browser drops it. No request from that page may send the
// URL on as a Referer.
describe('the Bing consent return page', () => {
  it.each([
    '/pro/dashboard/integrations?bing=confirm&bingAttempt=a&handoff=h',
    '/pro/dashboard/webmaster-tools?handoff=h',
  ])('sends no referrer from %s', (url) => {
    expect(policyFor(url)).toBe('no-referrer')
  })

  it.each([
    '/pro/dashboard/integrations',
    '/pro/dashboard/integrations?bing=connected',
    '/blog?handoff=h',
  ])('leaves the policy alone on %s', (url) => {
    expect(policyFor(url)).toBeNull()
  })
})
