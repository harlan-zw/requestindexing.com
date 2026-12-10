// The About you handoff on the last setup step, ported from gscdump.com
// (harlan-zw/gscdump.com#1766). The reader told About you what they want to
// do; this turns those answers into the next screen for the Site in the First
// Site report, and, for a reader who chose an agent, questions to ask it.
//
// Request Indexing has no MCP server of its own. The chosen agent reaches
// gscdump's, set up by Agent setup, so each question asks for saved URL
// Inspection verdicts only, as the Setup prompt does. gscdump's period,
// query, and connection-status prompts have no source here and are dropped.
//
// Answers are readable only while setup is open (`readOnboardingAnswers`), so
// the handoff lives on the last setup step. Pure, so the rules are tested
// without a Nuxt app. COPY.md, About you handoff.
import type { AgentSetupRoute } from '#layers/pro-gsc/shared/agent-setup'
import type { OnboardingAnswers, OnboardingIntentId } from '#layers/pro-saas/shared/onboarding-answers'
import { detectUnsupportedIndexNowHost } from '#layers/indexing/shared/indexnow-onboarding'
import { expandProSiteRoute, proSiteFeatureManifest } from '#layers/pro-features/shared/manifest'
import { AGENT_SETUP_OPTIONS } from '#layers/pro-gsc/shared/agent-setup'
import { CONNECT_SITE_ROUTE } from '#layers/pro-saas/shared/onboarding'
import { PRO_SHELL_COPY_OVERRIDES, REQUEST_INDEXING_SETUP_OFFER_COPY } from '../pro-shell'

export type AboutYouHandoffAnswers = Partial<Pick<OnboardingAnswers, 'role' | 'siteCount' | 'seoExperience' | 'intents'>>

export interface AboutYouNextStep {
  readonly id: OnboardingIntentId
  readonly title: string
  readonly description: string
  readonly actionLabel: string
  readonly to: string
}

export interface AboutYouQuestion {
  readonly id: 'not-indexed' | OnboardingIntentId
  readonly prompt: string
}

export interface AboutYouQuestions {
  readonly heading: string
  readonly description: string
  readonly items: readonly AboutYouQuestion[]
}

export type AboutYouHandoff
  = | { readonly _tag: 'Empty' }
    | {
      readonly _tag: 'Ready'
      readonly heading: string
      readonly description: string
      readonly nextSteps: readonly AboutYouNextStep[]
      /** Null when the reader skipped Agent setup. */
      readonly questions: AboutYouQuestions | null
    }

export interface AboutYouHandoffInput {
  readonly answers: AboutYouHandoffAnswers | null | undefined
  /** The Site in the First Site report: the app's own id and its host. */
  readonly site: { readonly id: string, readonly host: string }
  /** The agent chosen on Agent setup, or null after Skip agent setup. */
  readonly agent: AgentSetupRoute | null
}

/** COPY.md, About you handoff. */
export const ABOUT_YOU_HANDOFF_COPY = {
  heading: (host: string) => `Next steps for ${host}`,
  description: 'We chose these from your About you answers.',
  whyNot: {
    title: 'See why pages are not indexed',
    description: 'Read the reason Google gives for each page that is not indexed.',
    actionLabel: 'Open Indexing',
  },
  launch: {
    title: 'Find the pages Google does not index',
    description: 'Recovery groups the pages Google does not index, so you can decide which to keep.',
    actionLabel: 'Open Recovery',
  },
  questionsHeading: (agent: string, host: string) => `Ask ${agent} about ${host}`,
  questionsDescription: (agent: string) => `After you set up ${agent}, paste a question into the same chat.`,
  copyQuestion: 'Copy question',
  questionCopied: 'Question copied',
  /** Ends every question, so a question pasted alone still spends no URL Inspection. */
  savedOnly: 'Use saved URL Inspection verdicts only.',
} as const

const MAX_QUESTIONS = 3

function siteRoute(feature: 'indexing' | 'indexing.indexnow' | 'indexing.recovery', siteId: string): string {
  return expandProSiteRoute(proSiteFeatureManifest[feature].route, siteId)
}

/** A reader who looks after many sites, by their goal or by their site count. */
function wantsAnotherSite(answers: AboutYouHandoffAnswers): boolean {
  return Boolean(answers.intents?.includes('many-sites')) || answers.siteCount === '6-20' || answers.siteCount === '21+'
}

function nextStepFor(intent: OnboardingIntentId, site: AboutYouHandoffInput['site']): AboutYouNextStep | null {
  switch (intent) {
    case 'new-pages': {
      // A host that cannot serve a key file has nothing to set up.
      if (detectUnsupportedIndexNowHost(site.host))
        return null
      const offer = REQUEST_INDEXING_SETUP_OFFER_COPY.indexNow
      return { id: intent, title: offer.title, description: offer.body, actionLabel: offer.cta, to: siteRoute('indexing.indexnow', site.id) }
    }
    case 'why-not':
      return { id: intent, ...ABOUT_YOU_HANDOFF_COPY.whyNot, to: siteRoute('indexing', site.id) }
    case 'launch':
      return { id: intent, ...ABOUT_YOU_HANDOFF_COPY.launch, to: siteRoute('indexing.recovery', site.id) }
    case 'many-sites':
      return null
  }
}

function buildNextSteps(answers: AboutYouHandoffAnswers, site: AboutYouHandoffInput['site']): AboutYouNextStep[] {
  const steps = (answers.intents ?? [])
    .map(intent => nextStepFor(intent, site))
    .filter((step): step is AboutYouNextStep => step !== null)
  if (wantsAnotherSite(answers)) {
    const offer = PRO_SHELL_COPY_OVERRIDES.setupOffers.anotherSite
    steps.push({ id: 'many-sites', title: offer.title, description: offer.body, actionLabel: offer.cta, to: CONNECT_SITE_ROUTE })
  }
  return steps
}

/** Plain words for a reader new to SEO; Google's own terms for everyone else. */
function questionPrompts(host: string, plain: boolean): Record<AboutYouQuestion['id'], string | null> {
  return {
    'not-indexed': plain
      ? `Which pages on ${host} are missing from Google, and what reason does Google give?`
      : `Which pages on ${host} are not indexed, and what reason does Google give for each?`,
    'why-not': null,
    'new-pages': plain
      ? `Which pages on ${host} has Google found but not added yet?`
      : `Which pages on ${host} are discovered or crawled but not indexed yet?`,
    'launch': plain
      ? `Which pages on ${host} does Google say are moved or broken?`
      : `Which pages on ${host} redirect, return an error, or have another canonical in Google's verdicts?`,
    'many-sites': plain
      ? 'Which of my Sites has the most pages missing from Google?'
      : 'Which of my Sites has the most pages that are not indexed?',
  }
}

function agentName(route: AgentSetupRoute): string {
  if (route === 'coding-agent')
    return 'your coding agent'
  return AGENT_SETUP_OPTIONS.find(option => option.route === route)?.label ?? 'your agent'
}

function buildQuestions(answers: AboutYouHandoffAnswers, input: AboutYouHandoffInput): AboutYouQuestions | null {
  if (!input.agent)
    return null
  const prompts = questionPrompts(input.site.host, answers.seoExperience === 'new')
  const ids: AboutYouQuestion['id'][] = ['not-indexed', ...(answers.intents ?? [])]
  if (wantsAnotherSite(answers) && !ids.includes('many-sites'))
    ids.push('many-sites')
  const items = ids
    .map(id => ({ id, text: prompts[id] }))
    .filter((item): item is { id: AboutYouQuestion['id'], text: string } => item.text !== null)
    .slice(0, MAX_QUESTIONS)
    .map(item => ({ id: item.id, prompt: `${item.text} ${ABOUT_YOU_HANDOFF_COPY.savedOnly}` }))
  const name = agentName(input.agent)
  return {
    heading: ABOUT_YOU_HANDOFF_COPY.questionsHeading(name, input.site.host),
    description: ABOUT_YOU_HANDOFF_COPY.questionsDescription(name),
    items,
  }
}

function hasAnswers(answers: AboutYouHandoffAnswers | null | undefined): answers is AboutYouHandoffAnswers {
  return Boolean(answers && (answers.role || answers.siteCount || answers.seoExperience || answers.intents?.length))
}

/**
 * The handoff for one Site. Empty when the reader gave no About you answer,
 * or when the answers lead nowhere this app can send them.
 */
export function buildAboutYouHandoff(input: AboutYouHandoffInput): AboutYouHandoff {
  const { answers, site } = input
  if (!hasAnswers(answers))
    return { _tag: 'Empty' }
  const nextSteps = buildNextSteps(answers, site)
  const questions = buildQuestions(answers, input)
  if (!nextSteps.length && !questions)
    return { _tag: 'Empty' }
  return {
    _tag: 'Ready',
    heading: ABOUT_YOU_HANDOFF_COPY.heading(site.host),
    description: ABOUT_YOU_HANDOFF_COPY.description,
    nextSteps,
    questions,
  }
}
