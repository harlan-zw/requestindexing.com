import type { EmailSendResult, OutgoingEmail } from '~~/layers/core/server/utils/email'
import { sendEmail } from '~~/layers/core/server/utils/email'
import { assertDeliverableWebhookUrl, assertNoRedirect, ChannelError, classifyHttpStatus, SLACK_WEBHOOK_GONE_CODE } from './channel-errors'

export interface ChannelSendResult {
  externalId?: string
  metadata?: Record<string, unknown>
}

export interface EmailChannelPayload {
  to: string
  subject: string
  textBody: string
  htmlBody?: string
  headers?: Record<string, string>
}

export interface DiscordEmbed {
  title?: string
  description?: string
  url?: string
  color?: number
  fields?: Array<{ name: string, value: string, inline?: boolean }>
  footer?: { text: string }
  timestamp?: string
}

export interface DiscordChannelPayload {
  webhookUrl: string
  content?: string
  embeds?: DiscordEmbed[]
}

export interface SlackChannelPayload {
  webhookUrl: string
  text: string
  blocks?: Array<Record<string, unknown>>
}

export interface WebhookChannelPayload {
  url: string
  secret?: string
  eventType?: string
  deliveryId?: string
  payload: Record<string, unknown>
}

const SLACK_WEBHOOK_GONE: Record<string, string> = {
  invalid_token: 'the webhook was revoked',
  no_service: 'the webhook was removed',
  no_team: 'the workspace no longer exists',
  team_disabled: 'the workspace was disabled',
  channel_not_found: 'the channel was deleted',
  channel_is_archived: 'the channel was archived',
  action_prohibited: 'an admin blocked it',
}

async function hmacSha256Hex(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body))
  return Array.from(new Uint8Array(signature), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function sendEmailChannel(
  input: EmailChannelPayload,
  send: (message: OutgoingEmail) => Promise<EmailSendResult> = sendEmail,
): Promise<ChannelSendResult> {
  const result = await send({
    to: input.to,
    subject: input.subject,
    textBody: input.textBody,
    ...(input.htmlBody ? { htmlBody: input.htmlBody } : {}),
    ...(input.headers ? { headers: input.headers } : {}),
  })
  if (result._tag === 'NotConfigured') {
    throw new ChannelError({
      kind: 'terminal',
      code: 'email_not_configured',
      message: 'The EMAIL binding is not configured.',
    })
  }
  return {
    metadata: { emailOutcome: result._tag },
  }
}

export async function sendDiscordWebhookChannel(
  input: DiscordChannelPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<ChannelSendResult> {
  assertDeliverableWebhookUrl(input.webhookUrl, 'discord')
  const response = await fetchImpl(input.webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      content: input.content,
      embeds: input.embeds,
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  }).catch((err: unknown) => {
    throw new ChannelError({
      kind: 'retryable',
      code: 'network_error',
      message: err instanceof Error ? err.message : 'Discord webhook send failed',
      cause: err,
    })
  })
  assertNoRedirect(response)
  if (!response.ok) {
    throw new ChannelError({
      kind: classifyHttpStatus(response.status),
      code: `http_${response.status}`,
      message: `Discord webhook responded ${response.status}`,
    })
  }
  return {
    externalId: response.headers.get('x-request-id') || undefined,
  }
}

export async function sendSlackWebhookChannel(
  input: SlackChannelPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<ChannelSendResult> {
  assertDeliverableWebhookUrl(input.webhookUrl, 'slack')
  const response = await fetchImpl(input.webhookUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      text: input.text,
      blocks: input.blocks,
    }),
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  }).catch((err: unknown) => {
    throw new ChannelError({
      kind: 'retryable',
      code: 'network_error',
      message: err instanceof Error ? err.message : 'Slack webhook send failed',
      cause: err,
    })
  })
  assertNoRedirect(response)
  if (!response.ok) {
    const body = (await response.text()).trim()
    const gone = SLACK_WEBHOOK_GONE[body]
    if (gone) {
      throw new ChannelError({
        kind: 'terminal',
        code: SLACK_WEBHOOK_GONE_CODE,
        message: `Slack no longer accepts this webhook: ${gone}. Create a new incoming webhook in Slack and update this rule.`,
        providerResponse: { status: response.status, error: body },
      })
    }
    throw new ChannelError({
      kind: classifyHttpStatus(response.status),
      code: `http_${response.status}`,
      message: body ? `Slack rejected the message (${body}).` : 'Slack webhook send failed',
      providerResponse: { status: response.status, error: body },
    })
  }
  return {
    externalId: response.headers.get('x-slack-req-id') || undefined,
  }
}

export async function sendGenericWebhookChannel(
  input: WebhookChannelPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<ChannelSendResult> {
  assertDeliverableWebhookUrl(input.url, 'public')
  const body = JSON.stringify(input.payload)
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'user-agent': 'requestindexing-webhook/1',
  }
  if (input.eventType)
    headers['x-requestindexing-event'] = input.eventType
  if (input.deliveryId) {
    headers['idempotency-key'] = input.deliveryId
    headers['x-requestindexing-delivery-id'] = input.deliveryId
  }
  if (input.secret)
    headers['x-requestindexing-signature'] = `sha256=${await hmacSha256Hex(input.secret, body)}`

  const response = await fetchImpl(input.url, {
    method: 'POST',
    headers,
    body,
    redirect: 'manual',
    signal: AbortSignal.timeout(10_000),
  }).catch((err: unknown) => {
    const isTimeout = err instanceof Error && err.name === 'TimeoutError'
    throw new ChannelError({
      kind: 'retryable',
      code: isTimeout ? 'timeout' : 'network_error',
      message: err instanceof Error ? err.message : 'Webhook send failed',
      cause: err,
    })
  })
  assertNoRedirect(response)
  if (!response.ok) {
    throw new ChannelError({
      kind: classifyHttpStatus(response.status),
      code: `http_${response.status}`,
      message: `Webhook endpoint responded ${response.status}`,
    })
  }
  return {}
}
