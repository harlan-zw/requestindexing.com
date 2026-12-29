/**
 * Delivery-target URL policy for outbound webhook channels (Slack, Discord,
 * and generic webhooks). User-supplied URLs are an SSRF surface, so loopback,
 * RFC1918, link-local metadata, IP literals, and intranet hosts are refused at
 * both config-write time and send time.
 */

const BLOCKED_HOSTS = new Set(['localhost'])
const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.home.arpa', '.lan', '.intranet']

export interface WebhookUrlCheck {
  ok: boolean
  reason?: string
}

export type WebhookUrlPolicy = 'public' | 'slack' | 'discord'

export function checkPublicWebhookUrl(raw: string): WebhookUrlCheck {
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    return { ok: false, reason: 'not a valid URL' }
  }
  if (url.protocol !== 'https:')
    return { ok: false, reason: 'must use https' }
  if (url.username || url.password)
    return { ok: false, reason: 'must not embed credentials' }

  const host = url.hostname.replace(/\.$/, '').toLowerCase()
  if (host.startsWith('[') || /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host))
    return { ok: false, reason: 'IP-literal hosts are not allowed' }
  if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some(suffix => host.endsWith(suffix)))
    return { ok: false, reason: 'host resolves inside a private network' }
  if (!host.includes('.'))
    return { ok: false, reason: 'host must be a public DNS name' }

  return { ok: true }
}

function checkProviderWebhookUrl(
  raw: string,
  provider: 'Slack' | 'Discord',
  hostMatches: (hostname: string) => boolean,
  requiredPathPrefix: string,
): WebhookUrlCheck {
  const publicCheck = checkPublicWebhookUrl(raw)
  if (!publicCheck.ok)
    return publicCheck

  const url = new URL(raw)
  if (url.port)
    return { ok: false, reason: `${provider} webhooks must use the default https port` }
  if (!hostMatches(url.hostname.toLowerCase()) || !url.pathname.startsWith(requiredPathPrefix))
    return { ok: false, reason: `must be a ${provider} incoming webhook URL` }
  return { ok: true }
}

export function checkSlackWebhookUrl(raw: string): WebhookUrlCheck {
  return checkProviderWebhookUrl(
    raw,
    'Slack',
    hostname => /^hooks\.slack(?:-gov)?\.com$/.test(hostname),
    '/services/',
  )
}

export function checkDiscordWebhookUrl(raw: string): WebhookUrlCheck {
  return checkProviderWebhookUrl(
    raw,
    'Discord',
    hostname => /^(?:(?:canary|ptb)\.)?discord(?:app)?\.com$/.test(hostname),
    '/api/webhooks/',
  )
}

export function checkWebhookUrl(raw: string, policy: WebhookUrlPolicy): WebhookUrlCheck {
  switch (policy) {
    case 'public': return checkPublicWebhookUrl(raw)
    case 'slack': return checkSlackWebhookUrl(raw)
    case 'discord': return checkDiscordWebhookUrl(raw)
  }
}
