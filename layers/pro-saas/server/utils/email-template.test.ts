import { describe, expect, it } from 'vitest'
import { parseEmailTemplate, renderEmailTemplate } from './email-template'

const ctx = { baseUrl: 'https://requestindexing.com', unsubscribeUrl: 'https://requestindexing.com/api/unsubscribe?token=t' }

describe('email templates', () => {
  it('rejects a template that names an unknown token', () => {
    expect(() => parseEmailTemplate('---\nsubject: "Hi"\ndelayHours: 1\n---\n\nOpen {DASHBORD_URL}'))
      .toThrow('unknown token {DASHBORD_URL}')
  })

  it('rejects a template without a delay', () => {
    expect(() => parseEmailTemplate('---\nsubject: "Hi"\n---\n\nHello')).toThrow('no valid delayHours')
  })

  it('fills the links and greets a person without a name', () => {
    const template = parseEmailTemplate('---\nsubject: "Hi {firstName}"\ndelayHours: 0\n---\n\nHi {firstName},\n\n{INDEXING_URL}')

    expect(renderEmailTemplate(template, { ...ctx, firstName: '' })).toEqual({
      subject: 'Hi there',
      text: 'Hi there,\n\nhttps://requestindexing.com/pro/dashboard/indexing\n\n-- \nHarlan Wilton · requestindexing.com\nUnsubscribe: https://requestindexing.com/api/unsubscribe?token=t\n',
    })
  })

  it('fills values read at send time, and leaves out a paragraph whose value is null', () => {
    const template = parseEmailTemplate('---\nsubject: "Verdicts for {DOMAIN}"\ndelayHours: 0\n---\n\nIndexed: {INDEXED_COUNT}.\n\nAsk {AGENT_NAME}.\n\nHarlan')

    expect(renderEmailTemplate(template, { ...ctx, firstName: null, values: { DOMAIN: 'studio-example.de', INDEXED_COUNT: '6', AGENT_NAME: null } })).toEqual({
      subject: 'Verdicts for studio-example.de',
      text: 'Indexed: 6.\n\nHarlan\n\n-- \nHarlan Wilton · requestindexing.com\nUnsubscribe: https://requestindexing.com/api/unsubscribe?token=t\n',
    })
  })

  it('refuses to render a value the sender did not read', () => {
    const template = parseEmailTemplate('---\nsubject: "Hi"\ndelayHours: 0\n---\n\nIndexed: {INDEXED_COUNT}.')

    expect(() => renderEmailTemplate(template, { ...ctx, firstName: null })).toThrow('{INDEXED_COUNT} has no value')
  })
})
