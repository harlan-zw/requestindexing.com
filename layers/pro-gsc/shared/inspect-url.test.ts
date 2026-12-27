import { describe, expect, it } from 'vitest'
import { validateInspectUrl, validateInspectUrls } from './inspect-url'

describe('validateInspectUrl', () => {
  it('trims leading and trailing whitespace and strips fragments from a valid URL', () => {
    expect(validateInspectUrl('  https://clinic-example.org/discussion-topic?tab=1#section  ')).toEqual({
      _tag: 'Ok',
      url: 'https://clinic-example.org/discussion-topic?tab=1',
    })
  })

  it.each([
    'https://clinic-example.org/discussion topic',
    'https://clinic-example.org/discussion\ttopic',
    'https://clinic-example.org/discussion\ntopic',
    'https://clinic-example.org/search?q=one two',
  ])('rejects raw interior whitespace in %j before URL percent-encoding', (input) => {
    expect(validateInspectUrl(input)).toMatchObject({ _tag: 'Err', reason: 'whitespace' })
  })

  it.each([
    '',
    '   ',
    '\t\n',
  ])('rejects empty input %j', (input) => {
    expect(validateInspectUrl(input)).toMatchObject({ _tag: 'Err', reason: 'empty' })
  })

  it.each([
    'javascript:alert(1)',
    'ftp://clinic-example.org/file',
    'https://user:pass@clinic-example.org/private',
    '/relative/path',
    123,
    null,
  ])('rejects malformed or non-http input %j', (input) => {
    expect(validateInspectUrl(input)).toMatchObject({ _tag: 'Err', reason: 'invalid' })
  })
})

describe('validateInspectUrls', () => {
  it('returns trimmed URLs when every entry is valid and rejects the batch if any entry contains whitespace', () => {
    expect(validateInspectUrls(['  https://clinic-example.org/a  ', 'https://clinic-example.org/b'])).toEqual({
      _tag: 'Ok',
      urls: ['https://clinic-example.org/a', 'https://clinic-example.org/b'],
    })
    expect(validateInspectUrls(['https://clinic-example.org/a', 'https://clinic-example.org/discussion topic']))
      .toMatchObject({ _tag: 'Err', reason: 'whitespace' })
    expect(validateInspectUrls([])).toMatchObject({ _tag: 'Err', reason: 'empty' })
  })
})
