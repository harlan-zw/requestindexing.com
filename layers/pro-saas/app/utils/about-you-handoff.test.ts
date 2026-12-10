import { describe, expect, it } from 'vitest'
import { buildAboutYouHandoff } from './about-you-handoff'

const site = { id: 'ri_42', host: 'studio-example.de' }

function ready(handoff: ReturnType<typeof buildAboutYouHandoff>) {
  if (handoff._tag !== 'Ready')
    throw new Error(`expected a Ready handoff, got ${handoff._tag}`)
  return handoff
}

describe('buildAboutYouHandoff', () => {
  it('shows nothing when the reader skipped About you', () => {
    expect(buildAboutYouHandoff({ answers: null, site, agent: null })._tag).toBe('Empty')
    expect(buildAboutYouHandoff({ answers: { intents: [] }, site, agent: null })._tag).toBe('Empty')
  })

  it('turns each goal into the next screen for this Site, in the order the reader chose them', () => {
    const handoff = ready(buildAboutYouHandoff({ answers: { intents: ['why-not', 'new-pages', 'launch'] }, site, agent: null }))
    expect(handoff.heading).toBe('Next steps for studio-example.de')
    expect(handoff.nextSteps.map(step => [step.actionLabel, step.to])).toEqual([
      ['Open Indexing', '/pro/dashboard/sites/ri_42/indexing'],
      ['Set up IndexNow', '/pro/dashboard/sites/ri_42/indexing/indexnow'],
      ['Open Recovery', '/pro/dashboard/sites/ri_42/indexing/recovery'],
    ])
  })

  it('never offers IndexNow for a host that cannot serve a key file', () => {
    const handoff = buildAboutYouHandoff({ answers: { intents: ['new-pages'] }, site: { id: 'ri_42', host: 'studio-example.blogspot.com' }, agent: null })
    expect(handoff._tag).toBe('Empty')
  })

  it('offers another Site to a reader who looks after many sites', () => {
    for (const answers of [{ intents: ['many-sites' as const] }, { siteCount: '6-20' as const, intents: [] }, { siteCount: '21+' as const, intents: [] }]) {
      const handoff = ready(buildAboutYouHandoff({ answers, site, agent: null }))
      expect(handoff.nextSteps.map(step => step.to)).toEqual(['/pro/dashboard/sites/connect'])
      expect(handoff.nextSteps[0]!.title).toBe('Connect another Site')
    }
    expect(buildAboutYouHandoff({ answers: { siteCount: '1', intents: [] }, site, agent: null })._tag).toBe('Empty')
  })

  it('shows no agent questions when the reader skipped Agent setup', () => {
    const handoff = ready(buildAboutYouHandoff({ answers: { intents: ['why-not'] }, site, agent: null }))
    expect(handoff.questions).toBeNull()
  })

  it('writes questions for the chosen agent that read saved verdicts only', () => {
    const handoff = ready(buildAboutYouHandoff({ answers: { seoExperience: 'professional', intents: ['new-pages', 'launch'] }, site, agent: 'claude' }))
    expect(handoff.questions?.heading).toBe('Ask Claude about studio-example.de')
    expect(handoff.questions?.description).toBe('After you set up Claude, paste a question into the same chat.')
    const prompts = handoff.questions!.items.map(item => item.prompt)
    expect(prompts).toHaveLength(3)
    expect(prompts[0]).toContain('Which pages on studio-example.de are not indexed')
    expect(prompts[1]).toContain('discovered or crawled but not indexed')
    expect(prompts[2]).toContain('canonical')
    for (const prompt of prompts) {
      expect(prompt).toContain('Use saved URL Inspection verdicts only.')
      expect(prompt).not.toMatch(/inspect-url|\bpush|\bping|guaranteed/i)
    }
  })

  it('asks in plain words for a reader new to SEO', () => {
    const handoff = ready(buildAboutYouHandoff({ answers: { seoExperience: 'new', intents: ['launch'] }, site, agent: 'chatgpt' }))
    const prompts = handoff.questions!.items.map(item => item.prompt).join(' ')
    expect(prompts).toContain('missing from Google')
    expect(prompts).toContain('moved or broken')
    expect(prompts).not.toMatch(/canonical|crawled/i)
  })

  it('names a coding agent as the reader\'s own', () => {
    const handoff = ready(buildAboutYouHandoff({ answers: { role: 'solo', intents: [] }, site, agent: 'coding-agent' }))
    expect(handoff.nextSteps).toEqual([])
    expect(handoff.questions?.heading).toBe('Ask your coding agent about studio-example.de')
  })
})
