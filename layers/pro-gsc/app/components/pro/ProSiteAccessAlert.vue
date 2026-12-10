<script setup lang="ts">
import type { SiteAccessPrompt } from '#layers/pro-gsc/shared/site-access'
import { SITE_ACCESS_COPY } from '#layers/pro-gsc/shared/site-access'

// One Site lost Search Console access. The prompt says why and offers the fix
// that can restore it: Reconnect Google when permission is lost, Search Console
// when the property needs verifying. Check again is the page's own re-read.
const { prompt, checking = false } = defineProps<{
  prompt: SiteAccessPrompt
  checking?: boolean
}>()

const emit = defineEmits<{ check: [] }>()
</script>

<template>
  <UiAlert
    status="error"
    icon="caution"
    :title="prompt.title"
    :description="prompt.description"
    data-testid="site-access-lost-alert"
    :data-access-loss="prompt.loss"
  >
    <template #action>
      <div class="flex flex-wrap items-center gap-2">
        <UiButton
          v-if="prompt.reconnectHref"
          :to="prompt.reconnectHref"
          external
          purpose="cta"
          size="xs"
          class="min-h-11 sm:min-h-0"
          data-testid="site-access-reconnect"
        >
          {{ SITE_ACCESS_COPY.reconnect }}
        </UiButton>
        <UiButton
          :to="prompt.consoleUrl"
          target="_blank"
          purpose="secondary"
          size="xs"
          trailing-icon="external"
          class="min-h-11 sm:min-h-0"
        >
          {{ SITE_ACCESS_COPY.openConsole }}
        </UiButton>
        <UiButton
          purpose="secondary"
          size="xs"
          class="min-h-11 sm:min-h-0"
          :loading="checking"
          :disabled="checking"
          @click="emit('check')"
        >
          {{ SITE_ACCESS_COPY.checkAgain }}
        </UiButton>
      </div>
    </template>
  </UiAlert>
</template>
