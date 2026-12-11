<script setup lang="ts">
import type { OnboardingStepGuide } from '#layers/pro-saas/shared/onboarding-step-guide'

// The step guide: one card per setup step that says what the reader signs up
// for at this step, and why (COPY.md, Step guide assets). Developers shows the
// Agent setup guide in the same card. The page places it; this component only
// draws the card. The fill is the dashboard card's: the elevated tone at 35%
// over the page, mixed solid so the setup backdrop does not show through. The
// full elevated tone reads as a muddy olive in dark mode. In dark mode the
// default border matches the fill, so the card takes the accented border.
const { guide, name, dismissible = false } = defineProps<{
  guide: OnboardingStepGuide
  /** The step, or the page, that shows this guide. It names the heading. */
  name: string
  /** Show a close control so the reader can hide the guide. */
  dismissible?: boolean
}>()

const emit = defineEmits<{ dismiss: [] }>()

// One step guide shows at a time, so its name names the heading.
const headingId = computed(() => `step-guide-${name}-title`)
</script>

<template>
  <aside
    :aria-labelledby="headingId"
    :data-step-guide="name"
    class="space-y-4 rounded-(--ui-radius) border border-default bg-elevated p-5 shadow-(--elevation-raised) dark:border-accented"
  >
    <div class="space-y-1.5">
      <div class="flex items-start justify-between gap-2">
        <h2 :id="headingId" class="text-base font-medium text-highlighted">
          {{ guide.title }}
        </h2>
        <button
          v-if="dismissible"
          type="button"
          class="-mr-1 -mt-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-dimmed transition-colors hover:bg-muted hover:text-highlighted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          aria-label="Hide guide"
          data-testid="step-guide-dismiss"
          @click="emit('dismiss')"
        >
          <UiIcon name="close" class="size-4" aria-hidden="true" />
        </button>
      </div>
      <p class="text-sm text-muted">
        {{ guide.why }}
      </p>
    </div>

    <!-- The artifact comes before the facts: show, then tell. Questions
         are what the reader can ask their agent, drawn as chat bubbles. -->
    <ul v-if="guide.questions" class="space-y-2">
      <li
        v-for="question in guide.questions"
        :key="question"
        class="w-fit max-w-full rounded-lg rounded-bl-sm border border-primary/25 bg-primary/5 px-3 py-2 text-sm text-highlighted"
      >
        {{ question }}
      </li>
    </ul>

    <!-- The rows match the First Site report's: the URL in mono, then an
         amber dot with Google's coverage state, because none is indexed. -->
    <div v-if="guide.example" class="rounded-md border border-default bg-default px-3 py-2.5 dark:border-accented">
      <p class="text-sm font-medium text-muted">
        {{ guide.example.label }}
      </p>
      <ul class="mt-1.5 space-y-2">
        <li v-for="row in guide.example.rows" :key="row.path" class="min-w-0">
          <p class="truncate font-mono text-sm text-default">
            {{ row.path }}
          </p>
          <p class="flex items-center gap-1.5 text-sm text-muted">
            <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
            {{ row.coverage }}
          </p>
        </li>
      </ul>
    </div>

    <ul class="space-y-2.5 border-t border-default pt-4 text-sm text-muted dark:border-accented">
      <li v-for="fact in guide.facts" :key="fact" class="flex gap-2">
        <UiIcon name="check" class="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>{{ fact }}</span>
      </li>
    </ul>
  </aside>
</template>
