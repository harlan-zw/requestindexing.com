import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { createEmailSender, EMAIL_FROM } from './email'

function fakeBinding() {
  const sent: EmailMessageBuilder[] = []
  const binding: SendEmail = {
    send: async (message: EmailMessage | EmailMessageBuilder) => {
      sent.push(message as EmailMessageBuilder)
      return { messageId: 'm_1' }
    },
  }
  return { sent, binding }
}

describe('createEmailSender', () => {
  it('passes reply-to, bcc, and the one-click unsubscribe headers through', async () => {
    const { sent, binding } = fakeBinding()
    const send = createEmailSender({ binding, dev: false })

    expect(await send({
      to: 'ada@example.test',
      subject: 'Hello',
      textBody: 'Body\n',
      replyTo: 'ada@example.test',
      bcc: 'copy@example.test',
      headers: { 'List-Unsubscribe': '<https://requestindexing.com/u/x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    })).toEqual({ _tag: 'Sent' })

    expect(sent).toEqual([{
      from: { email: 'harlan@requestindexing.com', name: 'Harlan from Request Indexing' },
      to: 'ada@example.test',
      subject: 'Hello',
      text: 'Body\n',
      replyTo: 'ada@example.test',
      bcc: 'copy@example.test',
      headers: { 'List-Unsubscribe': '<https://requestindexing.com/u/x>', 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    }])
  })

  it('throws outside dev when the Worker has no EMAIL binding, so the caller retries', async () => {
    const send = createEmailSender({ binding: undefined, dev: false })

    await expect(send({ to: 'ada@example.test', subject: 'Hello', textBody: 'Body\n' })).rejects.toThrow('The EMAIL binding is not set')
  })

  it('reports NotConfigured on a dev server without the binding', async () => {
    const send = createEmailSender({ binding: undefined, dev: true })

    expect(await send({ to: 'ada@example.test', subject: 'Hello', textBody: 'Body\n' })).toEqual({ _tag: 'NotConfigured' })
  })

  it('throws when Cloudflare refuses, so a caller such as the drip retries', async () => {
    const send = createEmailSender({
      binding: { send: () => Promise.reject(new Error('Email Service unavailable')) },
      dev: false,
    })

    await expect(send({ to: 'ada@example.test', subject: 'Hello', textBody: 'Body\n' })).rejects.toThrow('Email Service unavailable')
  })
})

describe('the EMAIL binding in wrangler.toml', () => {
  // A Worker without the binding sends nothing and only logs a warning.
  // The deploy reads this file, so it must declare the binding and allow the sender.
  it('is declared and allows the sender address', () => {
    const wrangler = readFileSync(new URL('../../../../wrangler.toml', import.meta.url), 'utf8')
    const block = wrangler.match(/\[\[send_email\]\]\n([\s\S]*?)(?:\n\n|$)/)?.[1] ?? ''

    expect(block).toMatch(/^name = "EMAIL"$/m)
    expect(block).toContain(`"${EMAIL_FROM.email}"`)
  })
})
