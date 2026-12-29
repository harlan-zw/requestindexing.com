import type { WebhookUrlPolicy } from '../../../shared/webhook-url'
import { checkWebhookUrl } from '../../../shared/webhook-url'

export type ChannelErrorKind = 'retryable' | 'terminal'

export const SLACK_WEBHOOK_GONE_CODE = 'slack_webhook_gone'

export class ChannelError extends Error {
  public readonly kind: ChannelErrorKind
  public readonly code?: string
  public readonly providerResponse?: Record<string, unknown>
  public override readonly cause?: unknown

  constructor(opts: {
    kind: ChannelErrorKind
    message: string
    code?: string
    cause?: unknown
    providerResponse?: Record<string, unknown>
  }) {
    super(opts.message)
    this.name = 'ChannelError'
    this.kind = opts.kind
    this.code = opts.code
    this.providerResponse = opts.providerResponse
    this.cause = opts.cause
  }
}

export function isChannelError(value: unknown): value is ChannelError {
  return value instanceof ChannelError
}

/**
 * HTTP status classification: 4xx is terminal except 408, 425, and 429 which
 * are retryable. 5xx and network errors are retryable.
 */
export function classifyHttpStatus(status: number | undefined): ChannelErrorKind {
  if (!status)
    return 'retryable'
  if (status === 408 || status === 425 || status === 429)
    return 'retryable'
  if (status >= 400 && status < 500)
    return 'terminal'
  return 'retryable'
}

export function assertDeliverableWebhookUrl(url: string, policy: WebhookUrlPolicy = 'public'): void {
  const check = checkWebhookUrl(url, policy)
  if (!check.ok) {
    throw new ChannelError({
      kind: 'terminal',
      code: 'blocked_url',
      message: `Refusing webhook delivery: ${check.reason}`,
    })
  }
}

/**
 * Webhook fetches use `redirect: 'manual'`. Following a redirect would re-open
 * the URL policy at an unvalidated hop, so any 3xx is terminal.
 */
export function assertNoRedirect(response: Response): void {
  if (response.status >= 300 && response.status < 400) {
    throw new ChannelError({
      kind: 'terminal',
      code: 'redirect_blocked',
      message: `Webhook endpoint responded ${response.status}; redirects are not followed`,
    })
  }
}
