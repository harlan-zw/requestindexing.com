import { describe, expect, it } from 'vitest'
import { PUBLIC_FEEDBACK_COMMENT_MAX, PublicCommentFeedbackSchema, PublicThumbsFeedbackSchema } from './public-feedback'

describe('public feedback validation', () => {
  it('accepts valid tool slugs and comments up to 2000 characters', () => {
    expect(PublicCommentFeedbackSchema.parse({
      comment: '  Helpful result  ',
      toolId: 'google-indexing-checker',
    })).toEqual({
      comment: 'Helpful result',
      toolId: 'google-indexing-checker',
    })

    expect(PublicCommentFeedbackSchema.parse({
      comment: 'a'.repeat(PUBLIC_FEEDBACK_COMMENT_MAX),
    }).comment).toHaveLength(PUBLIC_FEEDBACK_COMMENT_MAX)

    expect(PublicThumbsFeedbackSchema.parse({
      thumbs: 'up',
      toolId: 'bulk-indexing-checker',
    })).toEqual({
      thumbs: 'up',
      toolId: 'bulk-indexing-checker',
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
})
