<script setup lang="ts">
import type { AgentSetupRoute } from '#layers/pro-gsc/shared/agent-setup'
import type { OnboardingAnswersState } from '#layers/pro-saas/shared/onboarding-answers'
import ProShellOnboardingFrame from '@nuxtseo/pro-shell/app/components/ProShellOnboardingFrame.vue'
import { useProShellCopy } from '@nuxtseo/pro-shell/app/composables/useProShellCopy'
import { useProShellOnboardingFlow, useProShellOnboardingSteps } from '@nuxtseo/pro-shell/app/composables/useProShellOnboarding'
import { REQUEST_HONOUR } from '@nuxtseo/pro-shell/shared/onboarding'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import ProSetupFirstSiteReport from '~~/layers/indexing/app/components/ProSetupFirstSiteReport.vue'

import ProOnboardingStepGuide from '~~/layers/pro-saas/app/components/pro/ProOnboardingStepGuide.vue'
import { FIRST_REPORT_COPY } from '#layers/indexing/shared/first-report'
import { AGENT_SETUP_COPY, AGENT_SETUP_OPTIONS, parseAgentSetupRoute } from '#layers/pro-gsc/shared/agent-setup'
import { parseGscConnectReturn } from '#layers/pro-gsc/shared/gsc-grant'
import { PRO_SHELL_ROUTES } from '#layers/pro-saas/app/pro-shell'
import { readProErrorMessage } from '#layers/pro-saas/shared/errors'
import { GSC_CONNECT_COPY } from '#layers/pro-saas/shared/gsc-connect-copy'
import {
  DASHBOARD_ROUTE,
  FIRST_RUN_FLOW,
  ONBOARDING_COMPLETION_COPY,
  onboardingConnectReturnTo,
  parseOnboardingStep,
  resolveGscConnection,
} from '#layers/pro-saas/shared/onboarding'
import { ONBOARDING_STEP_GUIDES } from '#layers/pro-saas/shared/onboarding-step-guide'
import { PAGE_TASK_ROUTE } from '#layers/pro-saas/shared/page-task'

// First-run setup keeps the step in the URL. Agent setup leads, then About you.
//
// The steps are registered on `@nuxtseo/pro-shell`'s Step registry
// (`shared/onboarding.ts`), and the shell's flow resolves the current one. The
// step lives in `?step=` so a Google round trip comes back where it left off,
// and so does a reload. Nothing is stored: a bare URL resumes from what the
// user has actually done, which is the only state that survives an abandoned
// tab. `agent`, `connect` and `sites` draw their own nav from the frame's `controls`;
// `sync` uses the frame's, which waits for a Site because finishing without
// one is refused.
definePageMeta({
  layout: 'pro-onboarding',
  title: 'Set up',
})

const route = useRoute()
const toast = useToast()
const frameCopy = useProShellCopy().onboarding
const { session, fetch: refreshSession } = useUserSession()
const { data: savedPage } = useFetch('/api/onboarding/page', { server: false, lazy: true })
watch(() => savedPage.value?._tag, (state) => {
  if (state === 'Available')
    void navigateTo(PAGE_TASK_ROUTE, { replace: true })
}, { immediate: true })

// The callback returns `?error=gsc_scope_missing` when the user unticked
// Search Console on Google's consent screen, and gscdump's lifecycle reports
// `scope_missing` for a returning user who did it before the callback checked.
// Either outranks a gscdump key left from an earlier grant, so the step shows
// the retry instead of "connected".
const gsc = computed(() => resolveGscConnection({
  gscdumpConnected: !!session.value?.gscdumpConnected,
  accountStatus: session.value?.gscdumpAccountStatus ?? null,
  error: route.query.error,
}))
const gscConnected = computed(() => gsc.value._tag === 'Connected')
// A Google round trip that came back with no grant: cancelled, or failed. Only
// an unconnected account shows it; a connected one keeps its grant.
const gscReturn = computed(() => gscConnected.value ? null : parseGscConnectReturn(route.query.error))
const siteCount = ref(session.value?.hasSites ? 1 : 0)
const hasSites = computed(() => siteCount.value > 0)

const signedInWithGithub = computed(() => session.value?.user?.authProvider === 'github')

// nuxtseo.com's escape hatch. The sites step needs a Site, but a Site that
// cannot connect must not trap the user: a Google account with no Search
// Console property, a gscdump outage, or a full Free allowance would. The form
// reports a property list with nothing to connect, a failed attempt, or a full
// allowance, and only then does the step's skip rule offer a skip. Skipping
// leaves setup open: the dashboard shows Connect a Site until a Site exists,
// and the gate then returns the user to the last step to finish.
const sitesBlocked = ref(false)

const finishing = ref(false)

async function finish(options: { skipSites?: boolean, setupAgent?: AgentSetupRoute, to?: string } = {}) {
  if (finishing.value)
    return
  finishing.value = true
  try {
    await getAppFetch()('/api/pro/onboarding/complete', {
      method: 'POST',
      body: options.skipSites ? { skipSites: true } : undefined,
    })
    await refreshSession()
    await navigateTo(options.setupAgent
      ? { path: PRO_SHELL_ROUTES.developers, query: { agent: options.setupAgent } }
      : options.to ?? DASHBOARD_ROUTE)
  }
  catch (err: unknown) {
    // The server says why, for example that Google must be connected first.
    toast.add({ title: 'Could not finish setup', description: readProErrorMessage(err) ?? undefined, color: 'error' })
  }
  finally {
    finishing.value = false
  }
}

function skipSites() {
  return finish({ skipSites: true })
}

const flow = useProShellOnboardingFlow({
  steps: useProShellOnboardingSteps(FIRST_RUN_FLOW),
  context: computed(() => ({ gsc: gsc.value, hasSites: hasSites.value, connectBlocked: sitesBlocked.value })),
  policy: REQUEST_HONOUR,
  finish: () => finish(),
})
const currentStep = computed(() => parseOnboardingStep(flow.current.value?.id) ?? 'connect')
const guideDismissed = ref(false)
const activeGuide = computed(() => {
  if (guideDismissed.value || currentStep.value === 'help' || (currentStep.value === 'sync' && !hasSites.value))
    return null
  return { name: currentStep.value, guide: ONBOARDING_STEP_GUIDES[currentStep.value] }
})
// Agent setup has its own exit, Skip agent setup, so the exit question
// shows on the web steps only.
const feedbackStep = computed(() => currentStep.value === 'agent' || currentStep.value === 'help' ? null : currentStep.value)

// The About you answers shape the last step's handoff. About you saves each
// answer by POST and leaves this read as it was, so arriving on the last step
// reads the answers again. A direct load reads them once, at setup.
const answersRead = useFetch<OnboardingAnswersState>('/api/pro/onboarding/answers', { server: false, lazy: true })
const onboardingAnswers = computed(() => answersRead.data.value?._tag === 'Open' ? answersRead.data.value.answers : null)
watch(currentStep, (step) => {
  if (step === 'sync')
    void answersRead.refresh()
})

// Agent setup keeps the chosen agent in `?agent=`. Step moves keep every
// other query key, and the Google return carries it, so Back reopens Agent
// setup with the same choice.
const agent = ref(parseAgentSetupRoute(route.query.agent))
const chosenAgent = computed(() => AGENT_SETUP_OPTIONS.find(option => option.route === agent.value))
watch(agent, (value) => {
  if (value && route.query.agent !== value)
    void navigateTo({ query: { ...route.query, agent: value } }, { replace: true })
})
watch(() => route.query.agent, (value) => {
  const parsed = parseAgentSetupRoute(value)
  if (parsed)
    agent.value = parsed
})

function recordAgentObservation(body: { type: 'agent_setup_skipped' } | { type: 'agent_setup_selected', agent: AgentSetupRoute }) {
  // Best-effort onboarding choice telemetry; must never block wizard navigation.
  void getAppFetch()('/api/pro/onboarding/observation', { method: 'POST', body }).catch(() => {})
}

async function handleAgentSkip(skip: () => void) {
  recordAgentObservation({ type: 'agent_setup_skipped' })
  if (route.query.agent) {
    const query = { ...route.query }
    delete query.agent
    agent.value = null
    await navigateTo({ query }, { replace: true })
  }
  skip()
}

function handleAgentNext(next: () => void) {
  if (agent.value)
    recordAgentObservation({ type: 'agent_setup_selected', agent: agent.value })
  next()
}

const returnToSites = computed(() => onboardingConnectReturnTo(agent.value))
// Read-only, as nuxtseo.com's setup asks: every setup step works with it, and
// Google's consent screen then lists one Search Console line instead of three.
// Sitemap submission and Add and verify ask for more when the reader uses them.
const gscConnectUrl = computed(() => `/auth/integrations/gsc/connect?scope=read&returnTo=${encodeURIComponent(returnToSites.value)}`)

// Coming back from Google, the session cookie is fresh but this page's copy is
// not. Refreshing on mount is what makes the connect step flip to "connected".
onMounted(() => refreshSession())

useRobotsRule(false)
useSeoMeta({ title: 'Set up Request Indexing' })
</script>

<template>
  <ProShellOnboardingFrame
    :flow="flow"
    :aside="!!activeGuide"
    :next-disabled="currentStep === 'sync' && !hasSites"
    :next-loading="finishing"
  >
    <template #step-agent="{ step, controls }">
      <ProOnboardingAgentStep
        v-model:agent="agent"
        :title="step.copy.title"
        :description="step.copy.description"
        @skip="handleAgentSkip(controls.skip)"
        @next="handleAgentNext(controls.next)"
      />
    </template>

    <template #step-help="{ controls }">
      <ProOnboardingAnswers @back="controls.back()" @continue="controls.next()" />
    </template>

    <template #step-connect="{ step, controls }">
      <div class="space-y-5">
        <UiAuthHeading size="md" :title="step.copy.title" :description="step.copy.description" />

        <ProAlert
          v-if="signedInWithGithub && !gscConnected"
          color="warning"
          icon="i-lucide-shield-check"
          title="Search Console needs a Google account"
          :description="GSC_CONNECT_COPY.githubSignIn"
        />

        <ProGscScopeMissingAlert v-if="gsc._tag === 'ScopeMissing'" />
        <ProGscConnectReturnAlert v-else-if="gscReturn" :result="gscReturn" />

        <div v-if="gscConnected" class="flex items-center gap-2 rounded-lg border border-default bg-elevated px-3 py-3">
          <UIcon name="i-heroicons-check-circle" class="size-5 shrink-0 text-primary" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-sm font-medium text-highlighted">
              Google Search Console is connected
            </p>
            <p v-if="session?.gscEmail" class="truncate text-xs text-muted">
              {{ session.gscEmail }}
            </p>
          </div>
        </div>

        <template v-else>
          <!-- What Google will ask for, then the one action. Access facts live
               in the consent preview and the step guide, so the step has no
               disclosure rows. -->
          <ProGscConsentPreview :scope-missing="gsc._tag === 'ScopeMissing'" />
          <!-- Google's sign-in branding: the full-colour G sits on white, so it
               keeps its colours on the primary button. -->
          <UiButton
            :to="gscConnectUrl"
            external
            purpose="cta"
            intensity="subtle"
            size="lg"
            block
            class="min-h-12"
            label="Connect Google Search Console"
            data-testid="connect-gsc-btn"
          >
            <template #leading>
              <span class="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-white" aria-hidden="true">
                <UIcon name="i-logos-google-icon" class="size-4" />
              </span>
            </template>
          </UiButton>
        </template>
      </div>

      <!-- One way forward: before a grant the Connect button drives the
           advance, so the footer is empty; after, it offers Continue. There
           is no skip (COPY.md, Connect Google assets). A member of a Team
           that already has a Site may continue without a grant. Back
           reopens About you. -->
      <UiWizardNav
        can-back
        :divider="false"
        :show-next="gscConnected || hasSites"
        :next-label="frameCopy.next"
        @back="controls.back()"
        @next="controls.next()"
      />
    </template>

    <template #step-sites="{ step, controls }">
      <div class="space-y-5">
        <UiAuthHeading size="md" :title="step.copy.title" :description="step.copy.description" />
        <ProSiteAddForm :gsc-return-to="returnToSites" @changed="siteCount = $event" @blocked="sitesBlocked = true" @unblocked="sitesBlocked = false" />
        <p v-if="step.skippable" class="flex flex-wrap items-center gap-x-1 text-sm text-muted">
          Can't connect your Site right now?
          <UButton
            variant="link"
            color="neutral"
            class="min-h-11 px-0 underline"
            label="Skip and connect it later"
            :loading="finishing"
            data-testid="skip-sites"
            @click="skipSites"
          />
        </p>
      </div>

      <UiWizardNav
        can-back
        :show-next="hasSites"
        :next-label="frameCopy.next"
        @back="controls.back()"
        @next="controls.next()"
      />
    </template>

    <!-- The First Site report is the step's result and follows the heading. -->
    <template #step-sync>
      <div v-if="hasSites" class="space-y-5">
        <UiAuthHeading size="md" :title="FIRST_REPORT_COPY.heading" />
        <ProSetupFirstSiteReport v-slot="{ siteId: reportSiteId, host: reportHost }">
          <!-- A next step finishes setup and opens its screen. -->
          <ProAboutYouHandoff
            :answers="onboardingAnswers"
            :site-id="reportSiteId"
            :host="reportHost"
            :agent="chosenAgent?.route ?? null"
            :busy="finishing"
            @open="finish({ to: $event.to })"
          />
        </ProSetupFirstSiteReport>
        <UiButton
          v-if="chosenAgent"
          purpose="secondary"
          class="min-h-11"
          :label="AGENT_SETUP_COPY.finish(chosenAgent.label)"
          :loading="finishing"
          @click="finish({ setupAgent: chosenAgent.route })"
        />
      </div>
      <UiAuthHeading
        v-else
        size="md"
        :title="ONBOARDING_COMPLETION_COPY.missingSite.title"
        :description="ONBOARDING_COMPLETION_COPY.missingSite.description"
      />
    </template>

    <template #after>
      <ProSetupExitFeedback v-if="feedbackStep" :step="feedbackStep" />
    </template>

    <!-- Native 2-column grid from `lg` (1024px) via ProShellOnboardingFrame's `#aside`
         slot so 1280px laptops and wider desktops keep the step guide beside the step. -->
    <template #aside>
      <div v-if="activeGuide" class="mt-6 lg:mt-0 lg:sticky lg:top-6">
        <ProOnboardingStepGuide :guide="activeGuide.guide" :name="activeGuide.name" dismissible @dismiss="guideDismissed = true" />
      </div>
    </template>
  </ProShellOnboardingFrame>
</template>
