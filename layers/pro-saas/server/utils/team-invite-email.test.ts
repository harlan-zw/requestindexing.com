import type { TeamInviteEmailInput } from '../../shared/team-invite-email'
import { describe, expect, it, vi } from 'vitest'
import { createEmailSender } from '~~/layers/core/server/utils/email'
import { sendTeamInviteEmail } from './team-invite-email'

const input: TeamInviteEmailInput = {
  inviterName: 'Ada',
  teamName: 'Acme',
  teamIsInvitersPersonal: false,
  role: 'editor',
  acceptUrl: 'https://requestindexing.com/team-invitations/inv_1',
  expiresAt: new Date('2026-11-20T12:00:00Z'),
}

function fakeBinding() {
  const sent: EmailMessageBuilder[] = []
  const binding: SendEmail = {
    send: async (message: EmailMessage | EmailMessageBuilder) => {
      sent.push(message as EmailMessageBuilder)
      return { messageId: `m_${sent.length}` }
    },
  }
  return { sent, binding }
}

describe('sendTeamInviteEmail over the app mailer', () => {
  it('sends the invitation as plain text from the Request Indexing address', async () => {
    const { sent, binding } = fakeBinding()
    const send = createEmailSender({ binding, dev: false })
    expect(await sendTeamInviteEmail({ send }, 'teammate@example.test', input, { invitationId: 1 })).toEqual({ _tag: 'Sent' })
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({
      from: { email: 'harlan@requestindexing.com', name: 'Harlan from Request Indexing' },
      to: 'teammate@example.test',
      subject: 'Ada invited you to Acme on Request Indexing',
    })
    expect(sent[0]!.html).toBeUndefined()
    expect(sent[0]!.text).toBe([
      'Ada invited you to Acme as Editor. You see the same Sites and indexing evidence they see.',
      'Accept the invitation: https://requestindexing.com/team-invitations/inv_1',
      'This link works until November 20. Sign in with this email address to accept it.',
      'If you were not expecting this, ignore this email.',
      'Request Indexing',
    ].join('\n\n').concat('\n'))
  })

  it('names the inviter\'s own personal Team as their Team', async () => {
    const { sent, binding } = fakeBinding()
    const send = createEmailSender({ binding, dev: false })
    await sendTeamInviteEmail({ send }, 'teammate@example.test', { ...input, teamName: 'Ada Lovelace', teamIsInvitersPersonal: true }, { invitationId: 1 })
    expect(sent[0]!.subject).toBe('Ada invited you to their Team on Request Indexing')
    expect(sent[0]!.text).toContain('Ada invited you to their Team as Editor.')
  })

  it('returns NotSent failed when a deployed Worker has no EMAIL binding', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = createEmailSender({ binding: undefined, dev: false })
    expect(await sendTeamInviteEmail({ send }, 'teammate@example.test', input, { invitationId: 1 })).toEqual({ _tag: 'NotSent', reason: 'failed' })
    warn.mockRestore()
  })

  it('returns NotSent not_configured on a dev server without the binding, before the dev skip', async () => {
    const send = createEmailSender({ binding: undefined, dev: true })
    expect(await sendTeamInviteEmail({ send }, 'teammate@example.test', input, { invitationId: 1 })).toEqual({ _tag: 'NotSent', reason: 'not_configured' })
  })

  it('returns NotSent dev when a dev server has the binding, and sends nothing', async () => {
    const { sent, binding } = fakeBinding()
    const send = createEmailSender({ binding, dev: true })
    expect(await sendTeamInviteEmail({ send }, 'teammate@example.test', input, { invitationId: 1 })).toEqual({ _tag: 'NotSent', reason: 'dev' })
    expect(sent).toEqual([])
  })

  it('returns NotSent failed when Cloudflare refuses, instead of throwing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const send = createEmailSender({
      binding: { send: () => Promise.reject(Object.assign(new Error('Recipient not allowed'), { code: 'E_RECIPIENT_NOT_ALLOWED' })) },
      dev: false,
    })
    expect(await sendTeamInviteEmail({ send }, 'teammate@example.test', input, { invitationId: 9 })).toEqual({ _tag: 'NotSent', reason: 'failed' })
    warn.mockRestore()
  })
})
