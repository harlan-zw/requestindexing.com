// The one outbound email path: the Cloudflare Email Service `EMAIL` binding,
// from one Request Indexing address. Every send honours the dev skip.
//
// This helper checks no switch. The onboarding drip checks
// NUXT_ONBOARDING_DRIP_ENABLED before it calls here. The Free allowance email
// and the team invitation email must always send, so they check no switch.

import { emailBinding } from './email-binding'

export interface OutgoingEmail {
  to: string
  subject: string
  textBody: string
  replyTo?: string
  bcc?: string
  /** Extra MIME headers, such as `List-Unsubscribe`. */
  headers?: Record<string, string>
}

/**
 * What the mailer did. `NotConfigured` is an error value: the Worker has no
 * `EMAIL` binding, so nothing was sent. A Cloudflare refusal still throws,
 * because a caller such as the drip retries on it.
 */
export type EmailSendResult
  = | { _tag: 'Sent' }
    | { _tag: 'Skipped', reason: 'dev' }
    | { _tag: 'NotConfigured' }

export interface EmailSenderDeps {
  /** The Cloudflare Email Service binding. Absent outside a Worker. */
  binding: SendEmail | undefined
  /** True on a local dev server, which sends nothing. */
  dev: boolean
}

/**
 * Replies come back to this address. Cloudflare Email Routing forwards them
 * to Harlan, and `wrangler.toml` allows it as a sender.
 */
export const EMAIL_FROM = { email: 'harlan@requestindexing.com', name: 'Harlan from Request Indexing' } as const

export function createEmailSender(deps: EmailSenderDeps): (message: OutgoingEmail) => Promise<EmailSendResult> {
  return async (message) => {
    // Checked before the dev skip, so a dev server reports the same missing
    // binding a misconfigured deploy would.
    if (!deps.binding)
      return { _tag: 'NotConfigured' }
    if (deps.dev)
      return { _tag: 'Skipped', reason: 'dev' }
    await deps.binding.send({
      from: { ...EMAIL_FROM },
      to: message.to,
      subject: message.subject,
      text: message.textBody,
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.bcc ? { bcc: message.bcc } : {}),
      ...(message.headers ? { headers: message.headers } : {}),
    })
    return { _tag: 'Sent' }
  }
}

export async function sendEmail(message: OutgoingEmail): Promise<EmailSendResult> {
  return createEmailSender({ binding: await emailBinding(), dev: import.meta.dev })(message)
}
