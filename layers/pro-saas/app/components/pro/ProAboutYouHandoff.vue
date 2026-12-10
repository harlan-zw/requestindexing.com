<script setup lang="ts">
import type { AgentSetupRoute } from '#layers/pro-gsc/shared/agent-setup'
import type { AboutYouHandoffAnswers, AboutYouNextStep } from '#layers/pro-saas/app/utils/about-you-handoff'
import { ref, useId, watch } from 'vue'
import { buildAboutYouHandoff, ABOUT_YOU_HANDOFF_COPY as copy } from '#layers/pro-saas/app/utils/about-you-handoff'

// The About you handoff (gscdump.com #1766): the next screen for each goal the
// reader chose, then questions for the agent they chose. A next step finishes
// setup and opens its screen, so the page owns the navigation through `open`.
const { answers = null, siteId, host, agent = null, busy = false } = defineProps<{
  answers?: AboutYouHandoffAnswers | null
  siteId: string
  host: string
  agent?: AgentSetupRoute | null
  /** True while setup is finishing, so a second click waits. */
  busy?: boolean
}>()

const emit = defineEmits<{ open: [step: AboutYouNextStep] }>()

const headingId = useId()
const handoff = computed(() => buildAboutYouHandoff({ answers, site: { id: siteId, host }, agent }))

// The step the reader chose shows the wait while setup finishes. The other
// steps stay disabled. A failed finish ends `busy`, so the wait clears.
const opening = ref<AboutYouNextStep['id'] | null>(null)
watch(() => busy, (next) => {
  if (!next)
    opening.value = null
})

function open(step: AboutYouNextStep) {
  if (busy)
    return
  opening.value = step.id
  emit('open', step)
}
</script>

<template>
  <section
    v-if="handoff._tag === 'Ready'"
    :aria-labelledby="headingId"
    class="space-y-3 border-t border-default pt-5 dark:border-accented"
    data-testid="about-you-handoff"
  >
    <div class="space-y-1">
      <h2 :id="headingId" class="text-base font-medium text-highlighted">
        {{ handoff.heading }}
      </h2>
      <p class="text-sm text-muted">
        {{ handoff.description }}
      </p>
    </div>

    <ul
      v-if="handoff.nextSteps.length"
      class="divide-y divide-default overflow-hidden rounded-(--ui-radius) border border-default bg-elevated dark:divide-accented dark:border-accented"
      data-testid="about-you-next-steps"
    >
      <li
        v-for="step in handoff.nextSteps"
        :key="step.id"
        class="flex flex-col items-start gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
        :data-next-step="step.id"
      >
        <div class="min-w-0 space-y-0.5">
          <p class="text-sm font-medium text-highlighted">
            {{ step.title }}
          </p>
          <p class="text-sm text-muted">
            {{ step.description }}
          </p>
        </div>
        <UiButton
          purpose="secondary"
          size="sm"
          class="min-h-11 shrink-0 sm:min-h-9"
          :label="step.actionLabel"
          :loading="busy && opening === step.id"
          :disabled="busy"
          @click="open(step)"
        />
      </li>
    </ul>

    <div v-if="handoff.questions" class="space-y-2" data-testid="about-you-questions">
      <div class="space-y-0.5">
        <h3 class="text-sm font-medium text-highlighted">
          {{ handoff.questions.heading }}
        </h3>
        <p class="text-sm text-muted">
          {{ handoff.questions.description }}
        </p>
      </div>
      <ul class="divide-y divide-default overflow-hidden rounded-(--ui-radius) border border-default bg-elevated dark:divide-accented dark:border-accented">
        <li
          v-for="item in handoff.questions.items"
          :key="item.id"
          class="flex items-start justify-between gap-3 px-4 py-2.5"
        >
          <p class="min-w-0 flex-1 text-sm leading-snug text-default">
            {{ item.prompt }}
          </p>
          <UiCopyButton
            :text="item.prompt"
            :label="copy.copyQuestion"
            :copied-label="copy.questionCopied"
            purpose="quiet"
            size="sm"
            class="min-h-11 shrink-0 sm:min-h-9"
          />
        </li>
      </ul>
    </div>
  </section>
</template>
