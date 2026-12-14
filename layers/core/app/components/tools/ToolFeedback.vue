<script setup lang="ts">
import type { CommentFeedbackSchemaOutput } from '@nuxtseo/design-system/shared/contracts/feedback'
import type { FeedbackReason, PublicThumbsFeedbackResponse } from '#shared/public-feedback'
import type { FreeToolId } from '#shared/tool-registry'
import type { FormSubmitEvent } from '#ui/types'
import { CommentFeedbackSchema, FEEDBACK_COMMENT_PATH, FEEDBACK_THUMBS_PATH } from '@nuxtseo/design-system/shared/contracts/feedback'
import { useSessionStorage } from '@vueuse/core'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import { TOOL_FEEDBACK_REASONS } from '#shared/public-feedback'

const props = defineProps<{
  toolId: FreeToolId
  context?: Record<string, unknown>
}>()

// Defer persisted read until mount so SSR and initial hydration match.
const hidden = useSessionStorage(() => `ri-tool-feedback-hidden:${props.toolId}`, false, { initOnMounted: true })

const thumbStatus = ref<false | 'loading' | 'submitted'>(false)
const reasonStatus = ref<false | 'loading' | 'submitted'>(false)
const commentStatus = ref<false | 'loading' | 'submitted'>(false)
const thumbsResponse = ref<PublicThumbsFeedbackResponse>()
const selectedReason = ref<FeedbackReason | null>(null)
const otherUpCount = computed(() => Math.max(0, (thumbsResponse.value?.stats.up ?? 0) - 1))
const commentTextarea = useTemplateRef<{ textareaRef?: HTMLTextAreaElement | null, $el?: Element }>('commentTextarea')
const toast = useToast()

const state = reactive<Partial<CommentFeedbackSchemaOutput>>({
  comment: undefined,
})

function focusCommentTextarea() {
  nextTick(() => {
    const target = commentTextarea.value?.textareaRef
      ?? (commentTextarea.value?.$el instanceof HTMLTextAreaElement
        ? commentTextarea.value.$el
        : commentTextarea.value?.$el?.querySelector('textarea'))
    target?.focus()
  })
}

function sendThumb(thumbs: 'up' | 'down') {
  thumbStatus.value = 'loading'
  getAppFetch()<PublicThumbsFeedbackResponse>(FEEDBACK_THUMBS_PATH, {
    method: 'POST',
    body: { thumbs, toolId: props.toolId, context: props.context },
  })
    .then((val) => {
      thumbStatus.value = 'submitted'
      thumbsResponse.value = val
      selectedReason.value = null
      reasonStatus.value = false
      trackToolFathomEvent(`tool:feedback:${thumbs}`)
      if (val.thumbs === 'down')
        focusCommentTextarea()
    })
    .catch(() => {
      thumbStatus.value = false
      toast.add({ title: 'Feedback not sent', description: 'Try again in a moment.', color: 'error' })
    })
}

function selectReason(reason: FeedbackReason) {
  if (reasonStatus.value === 'loading' || selectedReason.value === reason)
    return
  const previous = selectedReason.value
  selectedReason.value = reason

  const feedbackId = thumbsResponse.value?.feedbackId
  if (feedbackId === undefined)
    return

  reasonStatus.value = 'loading'
  getAppFetch()<PublicThumbsFeedbackResponse>(FEEDBACK_THUMBS_PATH, {
    method: 'POST',
    body: {
      thumbs: 'down',
      toolId: props.toolId,
      feedbackId,
      reason,
      context: props.context,
    },
  })
    .then((val) => {
      reasonStatus.value = 'submitted'
      thumbsResponse.value = { ...val, feedbackId: val.feedbackId ?? feedbackId }
    })
    .catch(() => {
      selectedReason.value = previous
      reasonStatus.value = false
      toast.add({ title: 'Feedback not sent', description: 'Try again in a moment.', color: 'error' })
    })
}

async function onSubmit(event: FormSubmitEvent<CommentFeedbackSchemaOutput>) {
  commentStatus.value = 'loading'
  await getAppFetch()(FEEDBACK_COMMENT_PATH, {
    method: 'POST',
    body: {
      ...event.data,
      toolId: props.toolId,
      context: props.context,
      ...(selectedReason.value ? { reason: selectedReason.value } : {}),
    },
  })
    .then(() => {
      commentStatus.value = 'submitted'
      toast.add({ title: 'Feedback sent', description: 'Thanks for helping us improve this checker.', color: 'success' })
    })
    .catch(() => {
      commentStatus.value = false
      toast.add({ title: 'Feedback not sent', description: 'Try again in a moment.', color: 'error' })
    })
}
</script>

<template>
  <UiCard v-if="!hidden" class="mt-6">
    <div class="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
      <div class="min-w-0">
        <div class="text-sm font-medium text-highlighted">
          Was this result helpful?
        </div>
        <p class="text-xs text-muted mt-0.5">
          Your feedback helps us improve
        </p>
      </div>

      <div class="col-span-2 row-start-2 flex flex-wrap items-center gap-3 sm:col-span-1 sm:col-start-2 sm:row-start-1">
        <template v-if="thumbStatus === 'submitted'">
          <div v-if="thumbsResponse?.thumbs === 'up'" class="flex items-center gap-2 text-success" role="status" aria-live="polite">
            <UiIcon name="thumbs-up" class="size-4" />
            <span class="text-sm">
              <template v-if="otherUpCount > 0">
                Thanks! {{ otherUpCount }} {{ otherUpCount > 1 ? 'others agree' : 'other agrees' }}
              </template>
              <template v-else>
                Thanks for the feedback
              </template>
            </span>
          </div>
          <div v-else class="flex items-center gap-2 text-muted" role="status" aria-live="polite">
            <UiIcon name="thumbs-down" class="size-4" />
            <span class="text-sm">Thanks for the feedback</span>
          </div>
        </template>
        <template v-else>
          <UButton
            type="button"
            color="neutral"
            variant="outline"
            size="sm"
            class="min-h-11 sm:min-h-0"
            :loading="thumbStatus === 'loading'"
            @click="sendThumb('up')"
          >
            <UiIcon name="thumbs-up" class="size-4" />
            <span>Useful</span>
          </UButton>
          <UButton
            type="button"
            color="neutral"
            variant="outline"
            size="sm"
            class="min-h-11 sm:min-h-0"
            :loading="thumbStatus === 'loading'"
            @click="sendThumb('down')"
          >
            <UiIcon name="thumbs-down" class="size-4" />
            <span>Needs work</span>
          </UButton>
        </template>
      </div>

      <UButton
        color="neutral"
        variant="ghost"
        size="xs"
        icon="close"
        aria-label="Dismiss feedback"
        class="col-start-2 row-start-1 min-h-11 min-w-11 justify-center sm:col-start-3 sm:min-h-0 sm:min-w-0"
        @click="hidden = true"
      />
    </div>

    <div v-if="thumbStatus === 'submitted' && thumbsResponse?.thumbs === 'down' && commentStatus !== 'submitted'" class="mt-4 pt-4 border-t border-default space-y-3">
      <div role="group" aria-label="What went wrong?" class="flex flex-wrap gap-2">
        <UButton
          v-for="item in TOOL_FEEDBACK_REASONS"
          :key="item.value"
          type="button"
          size="xs"
          :color="selectedReason === item.value ? 'primary' : 'neutral'"
          :variant="selectedReason === item.value ? 'subtle' : 'outline'"
          :aria-pressed="selectedReason === item.value"
          :disabled="reasonStatus === 'loading'"
          class="min-h-11 cursor-pointer transition-colors sm:min-h-0"
          @click="selectReason(item.value)"
        >
          {{ item.label }}
        </UButton>
      </div>

      <UForm :schema="CommentFeedbackSchema" :state="state" class="space-y-3" :validate-on="['change']" @submit="onSubmit">
        <UFormField label="What could be better?" name="comment">
          <UTextarea
            ref="commentTextarea"
            v-model="state.comment"
            placeholder="Tell us what was missing or confusing…"
            class="w-full"
            :rows="2"
            :maxlength="2000"
          />
        </UFormField>
        <div class="flex flex-col gap-2 sm:flex-row sm:items-center">
          <div class="w-full sm:w-fit">
            <UiButton type="submit" size="xs" purpose="cta" intensity="subtle" block :loading="commentStatus === 'loading'" class="min-h-11 justify-center sm:min-h-0">
              {{ commentStatus === 'loading' ? 'Sending…' : 'Send feedback' }}
            </UiButton>
          </div>
          <UButton type="button" size="xs" color="neutral" variant="ghost" class="min-h-11 w-full justify-center sm:min-h-0 sm:w-auto" @click="commentStatus = 'submitted'">
            Skip
          </UButton>
        </div>
      </UForm>
    </div>
  </UiCard>
</template>
