<script setup lang="ts">
import { ref } from 'vue'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import { PAGE_SETUP_COPY, PAGE_TASK_ROUTE } from '#layers/pro-saas/shared/page-task'
import { trackToolFathomEvent } from '../../composables/tools'

const { url } = defineProps<{ url?: string }>()
// The free tools answer from a Google `site:` search. This block offers the
// answer Google gives itself, URL Inspection, which the dashboard reads through
// gscdump once a visitor connects Google. Layout ported from nuxtseo.com's
// `ToolProMonitorCta`. The strings are COPY.md's Free tool assets.
//
// The tool pages are prerendered, so the session loads in the browser after
// mount. The link follows it rather than reading it once.
const { loggedIn } = useUserSession()
const saving = ref(false)
const error = ref('')

async function continuePage() {
  if (!url || saving.value)
    return
  saving.value = true
  error.value = ''
  trackToolFathomEvent('tool:inspection-cta')
  await getAppFetch()('/api/onboarding/page', { method: 'POST', body: { url } })
    .then(async () => { await navigateTo(loggedIn.value ? PAGE_TASK_ROUTE : '/pro/onboarding') })
    .catch(() => { error.value = PAGE_SETUP_COPY.unavailable })
  saving.value = false
}
</script>

<template>
  <div
    data-testid="tool-inspection-cta"
    class="p-5 rounded-xl bg-elevated border border-accented flex flex-col gap-4 sm:flex-row sm:items-center"
  >
    <div class="flex flex-1 items-start gap-3">
      <UIcon name="google" class="size-5 text-toned shrink-0 mt-0.5" />
      <div class="min-w-0">
        <p class="text-sm font-semibold text-highlighted">
          See Google's own verdict
        </p>
        <p class="text-sm text-muted mt-1">
          Search Console's URL Inspection says whether Google indexed a page, and if not, why. Request Indexing shows that answer for the Sites you connect.
        </p>
      </div>
    </div>
    <div class="w-full sm:w-fit sm:shrink-0">
      <UiButton
        v-if="url"
        :loading="saving"
        purpose="cta"
        intensity="subtle"
        block
        trailing-icon="next"
        class="min-h-11 justify-center sm:min-h-0"
        @click="continuePage"
      >
        {{ loggedIn ? 'Open Indexing' : 'Connect Google' }}
      </UiButton>
      <UiButton
        v-else
        :to="loggedIn ? '/pro/dashboard/indexing' : '/pro/onboarding'"
        purpose="cta"
        intensity="subtle"
        block
        trailing-icon="next"
        class="min-h-11 justify-center sm:min-h-0"
        @click="trackToolFathomEvent('tool:inspection-cta')"
      >
        {{ loggedIn ? 'Open Indexing' : 'Connect Google' }}
      </UiButton>
    </div>
    <p v-if="error" role="alert" class="text-sm text-error">
      {{ error }}
    </p>
  </div>
</template>
