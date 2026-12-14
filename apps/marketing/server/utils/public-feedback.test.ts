import { describe, expect, it } from 'vitest'
import {
  FeedbackReasonSchema,
  normalizeFeedbackPath,
  PUBLIC_FEEDBACK_COMMENT_MAX,
  PublicCommentFeedbackSchema,
  PublicThumbsFeedbackSchema,
  resolveFeedbackPath,
} from './public-feedback'

describe('public feedback validation', () => {
  it('accepts valid tool slugs, reasons, feedbackId, and comments up to 2000 characters', () => {
    expect(PublicCommentFeedbackSchema.parse({
      comment: '  Helpful result  ',
      toolId: 'google-indexing-checker',
      reason: 'wrong-result',
    })).toEqual({
      comment: 'Helpful result',
      toolId: 'google-indexing-checker',
      reason: 'wrong-result',
    })

    expect(PublicCommentFeedbackSchema.parse({
      comment: 'a'.repeat(PUBLIC_FEEDBACK_COMMENT_MAX),
    }).comment).toHaveLength(PUBLIC_FEEDBACK_COMMENT_MAX)

    expect(PublicThumbsFeedbackSchema.parse({
      thumbs: 'down',
      toolId: 'bulk-indexing-checker',
      feedbackId: 42,
      reason: 'too-slow',
    })).toEqual({
      thumbs: 'down',
      toolId: 'bulk-indexing-checker',
      feedbackId: 42,
      reason: 'too-slow',
    })
  })

  it('rejects comments exceeding 2000 characters or containing only whitespace', () => {
    expect(PublicCommentFeedbackSchema.safeParse({ comment: 'a'.repeat(PUBLIC_FEEDBACK_COMMENT_MAX + 1) }).success).toBe(false)
    expect(PublicCommentFeedbackSchema.safeParse({ comment: '     ' }).success).toBe(false)
  })

  it.each([
    '../admin',
    'Google-Checker',
    'tool/nested',
    'tool?foo=1',
    'tool with spaces',
    '',
  ])('rejects unsafe toolId %j on both comment and thumbs endpoints', (toolId) => {
    expect(PublicCommentFeedbackSchema.safeParse({ comment: 'Valid note', toolId }).success).toBe(false)
    expect(PublicThumbsFeedbackSchema.safeParse({ thumbs: 'down', toolId }).success).toBe(false)
  })

  it.each([
    ['wrong-result', true],
    ['too-slow', true],
    ['failed-to-load', true],
    ['missing-feature', true],
    ['other-reason', false],
    ['', false],
  ])('validates reason %j as %s', (reason, valid) => {
    expect(FeedbackReasonSchema.safeParse(reason).success).toBe(valid)
    expect(PublicThumbsFeedbackSchema.safeParse({ thumbs: 'down', reason }).success).toBe(valid)
    expect(PublicCommentFeedbackSchema.safeParse({ comment: 'Valid note', reason }).success).toBe(valid)
  })

  it('rejects non-positive or non-integer feedbackId values', () => {
    expect(PublicThumbsFeedbackSchema.safeParse({ thumbs: 'down', feedbackId: 0 }).success).toBe(false)
    expect(PublicThumbsFeedbackSchema.safeParse({ thumbs: 'down', feedbackId: -3 }).success).toBe(false)
    expect(PublicThumbsFeedbackSchema.safeParse({ thumbs: 'down', feedbackId: 1.5 }).success).toBe(false)
    expect(PublicThumbsFeedbackSchema.safeParse({ thumbs: 'down', feedbackId: '42' }).success).toBe(false)
  })
})

describe('canonical feedback path normalization', () => {
  it.each([
    [undefined, '/'],
    [null, '/'],
    ['', '/'],
    ['   ', '/'],
    ['/', '/'],
    ['///', '/'],
    ['guides/indexnow-setup', '/guides/indexnow-setup'],
    ['/guides/indexnow-setup/', '/guides/indexnow-setup'],
    ['///guides/indexnow-setup///', '/guides/indexnow-setup'],
    ['/tools/google-indexing-checker/', '/tools/google-indexing-checker'],
  ])('normalizes %j to %j', (raw, expected) => {
    expect(normalizeFeedbackPath(raw)).toBe(expected)
  })

  it('resolves canonical path from toolId or referer URL', () => {
    expect(resolveFeedbackPath({ toolId: 'google-indexing-checker', referer: 'https://requestindexing.com/other/' })).toBe('/tools/google-indexing-checker')
    expect(resolveFeedbackPath({ referer: 'https://requestindexing.com/guides/indexnow-setup/?ref=nav#top' })).toBe('/guides/indexnow-setup')
    expect(resolveFeedbackPath({ referer: 'https://requestindexing.com/' })).toBe('/')
    expect(resolveFeedbackPath({})).toBe('/')
  })
})
