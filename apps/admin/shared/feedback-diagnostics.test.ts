import { describe, expect, it } from 'vitest'
import { extractFeedbackDiagnostics, readFeedbackSource } from './feedback-diagnostics'

describe('extractFeedbackDiagnostics', () => {
  it('extracts structured diagnostic rows and client errors from feedback metadata', () => {
    const result = extractFeedbackDiagnostics({
      source: 'dashboard-drawer',
      intent: 'bug',
      sentiment: 'sad',
      siteId: 's_123',
      toolId: 'google-indexing-checker',
      teamId: 42,
      viewport: '1440x900',
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      clientErrors: ['[api] 500 /api/pro/sites', '', '[console] TypeError: boom'],
    })

    expect(result.rows).toEqual([
      { key: 'source', label: 'Source', value: 'dashboard-drawer' },
      { key: 'intent', label: 'Intent', value: 'bug' },
      { key: 'sentiment', label: 'Sentiment', value: 'sad' },
      { key: 'siteId', label: 'Site ID', value: 's_123' },
      { key: 'toolId', label: 'Tool ID', value: 'google-indexing-checker' },
      { key: 'teamId', label: 'Team ID', value: '42' },
      { key: 'viewport', label: 'Viewport', value: '1440x900' },
      {
        key: 'userAgent',
        label: 'User agent',
        value: 'Chrome · macOS',
        title: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36',
      },
    ])
    expect(result.clientErrors).toEqual([
      '[api] 500 /api/pro/sites',
      '[console] TypeError: boom',
    ])
  })

  it('falls back to metadata.type when source is absent and handles null metadata', () => {
    expect(readFeedbackSource({ type: 'account_delete' })).toBe('account_delete')
    expect(extractFeedbackDiagnostics(null)).toEqual({ rows: [], clientErrors: [] })
  })
})
