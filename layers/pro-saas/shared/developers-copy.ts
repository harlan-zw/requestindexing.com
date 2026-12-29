import type { OnboardingStepGuide } from './onboarding-step-guide'

// COPY.md, Developers assets: the strings the Developers page adds around the
// agent panel. The panel's own strings stay in `AGENT_SETUP_COPY`. The lead,
// the Connect label, and the API keys hint match gscdump.com's Developers page,
// so the family reads the same.

export const DEVELOPERS_COPY = {
  /** The agents section's heading, for screen readers. GLOSSARY.md names the section Agent setup. */
  agentsHeading: 'Agent setup',
  lead: 'You can connect more than one agent. Each one signs in on its own.',
  connect: 'Connect',
  apiKeysHeading: 'API keys',
  apiKeysHint: 'For scripts and SDKs. Agents do not need a key.',
  keyNamePlaceholder: 'Deploy script',
  keyInExample: 'The HTTP example below includes this key.',
  httpExample: 'HTTP example',
  apiGuide: 'Read the API guide',
} as const

/**
 * The guide card beside the agents on the Developers page. The questions match
 * what the Setup prompt asks the agent to report (`agent-setup.ts`).
 */
export const DEVELOPERS_AGENT_GUIDE: OnboardingStepGuide = {
  title: 'Why use an agent',
  why: 'Ask about your pages in the chat you already use.',
  questions: [
    'How many of my pages has Google indexed?',
    'Which pages did Google leave out, and why?',
  ],
  facts: [
    'Your agent signs in to gscdump, the engine behind Request Indexing. Use the same Google account for both.',
    'The Setup prompt holds no API key, cookie, or token.',
  ],
}
