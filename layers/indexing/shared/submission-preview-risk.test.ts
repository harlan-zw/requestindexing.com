import { describe, expect, it } from 'vitest'
import { assessSubmissionPreviewRisk } from './submission-preview-risk'

describe('assessSubmissionPreviewRisk', () => {
  it('lets a lone free-host Site submit when the Team roster is known', () => {
    expect(assessSubmissionPreviewRisk('demo-app.github.io', ['https://demo-app.github.io/']).risky).toBe(false)
  })

  it('asks for confirmation on a free-host mirror of a custom domain in the Team', () => {
    expect(assessSubmissionPreviewRisk('demo-app.github.io', ['sc-domain:demo-app.com', 'https://demo-app.github.io/']).risky).toBe(true)
  })

  it('asks for confirmation on a free host while the Team roster is unknown', () => {
    const risk = assessSubmissionPreviewRisk('demo-app.github.io', null)
    expect(risk).toMatchObject({ risky: true, severity: 'warn' })
    expect(risk.reason).toBe('Hosted on github.io. Confirm this is a live production Site before submitting URLs to search engines.')
  })

  it('reads a custom domain as production while the Team roster is unknown', () => {
    expect(assessSubmissionPreviewRisk('https://example.com/', null).risky).toBe(false)
  })

  it('keeps a staging host as a preview with or without the roster', () => {
    expect(assessSubmissionPreviewRisk('staging.example.com', null).risky).toBe(true)
    expect(assessSubmissionPreviewRisk('staging.example.com', []).risky).toBe(true)
  })
})
