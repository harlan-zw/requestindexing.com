<script setup lang="ts">
import type { UiTableColumn } from '@nuxtseo/design-system/app/shared/table'
import type { FeedbackResolutionStatus, FeedbackStatus } from '#layers/pro-saas/shared/feedback'
import { shouldDefaultNotifyReporter } from '@nuxtseo/pro-shell/shared/feedback'
import { watchDebounced } from '@vueuse/core'
import { getAppFetch } from '~~/layers/core/app/utils/app-fetch'
import { FEEDBACK_STATUSES, resolveFeedbackStatus } from '#layers/pro-saas/shared/feedback'
import { extractFeedbackDiagnostics, readFeedbackSource } from '../../../shared/feedback-diagnostics'

// Feedback reports from the Send feedback drawer, read through the
// `pro-feedback` admin resource. The `admin` layout refuses a non-admin, and
// the route refuses one again with a 403.
definePageMeta({
  layout: 'admin',
  title: 'Feedback reports',
})

interface FeedbackReport {
  id: number
  path: string
  thumb: 'up' | 'down' | null
  comment: string | null
  metadata: Record<string, unknown> | null
  createdAt: string | null
  userId: number | null
  status: FeedbackStatus
  triageNote: string | null
  resolutionNote: string | null
  fixRef: string | null
  fixedAt: string | null
  repliedAt: string | null
}

interface FeedbackListing {
  rows: FeedbackReport[]
  total: number
  relations?: { users?: Record<string, { email?: string | null, name?: string | null }> }
}

const PER_PAGE = 25
const page = ref(1)
const statusFilter = ref<string>('open')
const search = ref('')
const listing = ref<FeedbackListing | null>(null)
const failure = ref<string | null>(null)

const editing = ref<FeedbackReport | null>(null)
const saving = ref(false)
const saveError = ref<string | null>(null)
const saveNotice = ref<string | null>(null)
const notifyTouched = ref(false)
const draft = reactive({
  status: 'new' as FeedbackStatus,
  resolutionNote: '',
  triageNote: '',
  fixRef: '',
  notifyReporter: false,
})

const statusFilterItems = [
  { label: 'Needs review', value: 'open' },
  { label: 'Fixed, not replied', value: 'fixed_unreplied' },
  { label: 'All statuses', value: 'all' },
  ...FEEDBACK_STATUSES.map(value => ({ label: value, value })),
]

const PUBLIC_RESOLUTION_LABELS: Record<FeedbackResolutionStatus, string> = {
  received: 'Received',
  in_progress: 'In progress',
  fixed: 'Fixed',
  replied: 'Replied',
  closed: 'Closed',
}

function resolutionBadgeColor(resolution: FeedbackResolutionStatus): 'warning' | 'info' | 'success' | 'neutral' {
  switch (resolution) {
    case 'in_progress':
      return 'info'
    case 'fixed':
    case 'replied':
      return 'success'
    default:
      return 'neutral'
  }
}

const reporterResolution = computed(() => resolveFeedbackStatus(draft.status))
const reporterResolutionLabel = computed(() => PUBLIC_RESOLUTION_LABELS[reporterResolution.value])
const reporterNotePreview = computed(() => draft.resolutionNote.trim())
const editingReporterEmail = computed(() => {
  const userId = editing.value?.userId
  if (userId == null)
    return null
  return listing.value?.relations?.users?.[String(userId)]?.email ?? null
})
const editingDiagnostics = computed(() => extractFeedbackDiagnostics(editing.value?.metadata))
const canNotifyReporter = computed(() => Boolean(editingReporterEmail.value) && (draft.status === 'fixed' || draft.status === 'replied'))

watch([() => draft.status, () => draft.resolutionNote, editingReporterEmail], () => {
  const report = editing.value
  if (!report)
    return
  if (!canNotifyReporter.value) {
    draft.notifyReporter = false
    return
  }
  if (!notifyTouched.value) {
    draft.notifyReporter = shouldDefaultNotifyReporter({
      beforeStatus: report.status ?? 'new',
      afterStatus: draft.status,
      beforeNote: report.resolutionNote,
      afterNote: draft.resolutionNote,
      hasReporterEmail: Boolean(editingReporterEmail.value),
    })
  }
})

async function load() {
  failure.value = null
  const query: Record<string, string | number> = { page: page.value, perPage: PER_PAGE }
  if (statusFilter.value !== 'all')
    query['filter[status]'] = statusFilter.value
  const trimmedSearch = search.value.trim()
  if (trimmedSearch)
    query.search = trimmedSearch
  listing.value = await getAppFetch()<FeedbackListing>('/api/admin/resources/pro-feedback', { query })
    .catch((error: unknown) => {
      failure.value = error instanceof Error ? error.message : 'Feedback reports could not load.'
      return null
    })
}
onMounted(load)
watch(page, load)
watch(statusFilter, () => {
  if (page.value !== 1)
    page.value = 1
  else
    void load()
})
watchDebounced(search, () => {
  if (page.value !== 1)
    page.value = 1
  else
    void load()
}, { debounce: 250 })

const statusItems = FEEDBACK_STATUSES.map(value => ({ label: value, value }))

function statusBadgeColor(status: FeedbackStatus): 'warning' | 'info' | 'success' | 'neutral' {
  switch (status) {
    case 'new':
      return 'warning'
    case 'triaged':
    case 'fixing':
      return 'info'
    case 'fixed':
    case 'replied':
      return 'success'
    default:
      return 'neutral'
  }
}

function saveReviewErrorMessage(error: unknown): string {
  const payload = typeof error === 'object' && error !== null && 'data' in error
    ? (error as { data?: { message?: string, data?: { issues?: Array<{ message?: string }> } } }).data
    : undefined
  const issue = payload?.data?.issues?.find(item => typeof item.message === 'string' && item.message.trim().length > 0)?.message
  if (issue)
    return issue
  if (typeof payload?.message === 'string' && payload.message.trim().length > 0)
    return payload.message
  return error instanceof Error ? error.message : 'Feedback could not be saved.'
}

function openReview(report: FeedbackReport) {
  if (saving.value)
    return
  editing.value = report
  draft.status = report.status ?? 'new'
  draft.resolutionNote = report.resolutionNote ?? ''
  draft.triageNote = report.triageNote ?? ''
  draft.fixRef = report.fixRef ?? ''
  draft.notifyReporter = false
  notifyTouched.value = false
  saveError.value = null
  saveNotice.value = null
}

async function saveReview() {
  const target = editing.value
  if (!target || saving.value)
    return
  saving.value = true
  saveError.value = null
  await getAppFetch()<{ reporterNotification?: { _tag: 'Sent', email: string } | { _tag: 'Skipped', email: string, reason: string } | { _tag: 'Failed', message: string } | { _tag: 'NoEmail' } }>(`/api/admin/feedback/${target.id}`, {
    method: 'PATCH',
    body: {
      status: draft.status,
      resolutionNote: draft.resolutionNote.trim() || null,
      triageNote: draft.triageNote.trim() || null,
      fixRef: draft.fixRef.trim() || null,
      notifyReporter: draft.notifyReporter && canNotifyReporter.value,
    },
  })
    .then(async (res) => {
      const outcome = res?.reporterNotification
      if (outcome?._tag === 'Failed')
        saveNotice.value = `Saved, but email failed: ${outcome.message}`
      else if (outcome?._tag === 'Sent')
        saveNotice.value = `Saved and emailed ${outcome.email}.`
      else if (outcome?._tag === 'Skipped')
        saveNotice.value = `Saved. Email skipped (${outcome.reason}).`
      if (editing.value?.id === target.id)
        editing.value = null
      await load()
    })
    .catch((error: unknown) => {
      saveError.value = saveReviewErrorMessage(error)
    })
    .finally(() => {
      saving.value = false
    })
}

function onSaveShortcut(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !saving.value) {
    e.preventDefault()
    void saveReview()
  }
}

function intentBadgeColor(intent: string): 'error' | 'info' | 'warning' | 'neutral' {
  switch (intent) {
    case 'bug':
      return 'error'
    case 'improvement':
      return 'info'
    case 'question':
      return 'warning'
    default:
      return 'neutral'
  }
}

interface Row {
  id: number
  submitted: string
  sentiment: string
  intent: string
  source: string
  status: FeedbackStatus
  comment: string
  resolutionNote: string
  path: string
  user: string
  report: FeedbackReport
}

function metadataText(report: FeedbackReport, key: string): string {
  const value = report.metadata?.[key]
  return typeof value === 'string' ? value : ''
}

const rows = computed<Row[]>(() => (listing.value?.rows ?? []).map((report) => {
  const user = report.userId === null ? undefined : listing.value?.relations?.users?.[String(report.userId)]
  return {
    id: report.id,
    submitted: report.createdAt ? new Date(report.createdAt).toLocaleString() : '',
    sentiment: metadataText(report, 'sentiment') || report.thumb || '',
    intent: metadataText(report, 'intent'),
    source: readFeedbackSource(report.metadata),
    status: report.status ?? 'new',
    comment: report.comment ?? '',
    resolutionNote: report.resolutionNote ?? '',
    path: report.path,
    user: user?.email ?? user?.name ?? (report.userId === null ? '' : `User ${report.userId}`),
    report,
  }
}))

const columns: UiTableColumn<Row>[] = [
  { accessorKey: 'submitted', header: 'Submitted' },
  { accessorKey: 'user', header: 'User' },
  { accessorKey: 'status', header: 'Status' },
  { accessorKey: 'intent', header: 'Intent' },
  { accessorKey: 'source', header: 'Source' },
  { accessorKey: 'sentiment', header: 'Sentiment' },
  { accessorKey: 'comment', header: 'Comment' },
  { accessorKey: 'path', header: 'Path' },
  { id: 'actions', header: '' },
]
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 class="text-lg font-semibold text-highlighted">
          Feedback reports
        </h1>
        <p class="text-sm text-muted">
          Reports from the Send feedback drawer, newest first.
        </p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <UiInput
          v-model="search"
          icon="i-lucide-search"
          placeholder="Search comment, path, or note"
          aria-label="Search feedback"
          class="w-60"
        />
        <UiSelect
          v-model="statusFilter"
          :items="statusFilterItems"
          value-key="value"
          aria-label="Filter by status"
          class="min-w-44"
        />
        <UButton variant="outline" color="neutral" size="sm" class="min-h-11 sm:min-h-0" @click="load()">
          Refresh
        </UButton>
      </div>
    </div>
    <UiAlert v-if="failure" status="error" title="Feedback reports could not load." :description="failure" />
    <UiAlert v-if="saveNotice" status="neutral" :description="saveNotice" />
    <UiTable label="Feedback reports" :data="rows" :columns="columns" :loading="!listing && !failure" disable-pagination bordered>
      <template #empty>
        <span class="text-sm text-muted">No feedback reports yet.</span>
      </template>
      <template #status-cell="{ row }">
        <UBadge variant="subtle" :color="statusBadgeColor(row.original.status)">
          {{ row.original.status }}
        </UBadge>
      </template>
      <template #intent-cell="{ row }">
        <UBadge v-if="row.original.intent" variant="subtle" :color="intentBadgeColor(row.original.intent)">
          {{ row.original.intent }}
        </UBadge>
      </template>
      <template #source-cell="{ row }">
        <UBadge v-if="row.original.source" variant="subtle" color="neutral">
          {{ row.original.source }}
        </UBadge>
      </template>
      <template #comment-cell="{ row }">
        <div class="max-w-md space-y-1">
          <p class="whitespace-pre-wrap text-sm">
            {{ row.original.comment }}
          </p>
          <p v-if="row.original.resolutionNote" class="whitespace-pre-wrap text-xs text-muted">
            Resolution: {{ row.original.resolutionNote }}
          </p>
        </div>
      </template>
      <template #actions-cell="{ row }">
        <UButton size="xs" variant="outline" color="neutral" class="min-h-11 sm:min-h-0" @click="openReview(row.original.report)">
          Review
        </UButton>
      </template>
    </UiTable>
    <UPagination v-if="(listing?.total ?? 0) > PER_PAGE" v-model:page="page" :total="listing?.total ?? 0" :items-per-page="PER_PAGE" />

    <UModal :open="editing !== null" title="Review feedback" @update:open="value => { if (!value && !saving) editing = null }">
      <template #body>
        <form v-if="editing" class="space-y-4" @submit.prevent="saveReview">
          <!-- Original submission context so the reviewer sees what they are resolving -->
          <div class="rounded-lg bg-elevated px-3 py-2.5 space-y-1">
            <p class="text-sm text-default whitespace-pre-wrap break-words">
              {{ editing.comment || 'No comment' }}
            </p>
            <p class="text-xs font-mono text-muted truncate" :title="editing.path">
              {{ editing.path }}
            </p>
          </div>

          <!-- Captured diagnostics -->
          <div
            v-if="editingDiagnostics.rows.length || editingDiagnostics.clientErrors.length"
            class="rounded-lg border border-default bg-elevated px-3 py-2.5 space-y-2"
          >
            <p class="text-xs font-medium text-muted">
              Diagnostics
            </p>
            <dl v-if="editingDiagnostics.rows.length" class="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5 text-xs">
              <div v-for="row in editingDiagnostics.rows" :key="row.key" class="flex items-baseline gap-2 min-w-0">
                <dt class="shrink-0 text-muted">
                  {{ row.label }}
                </dt>
                <dd class="min-w-0 truncate font-mono text-default" :title="row.title ?? row.value">
                  {{ row.value }}
                </dd>
              </div>
            </dl>
            <div v-if="editingDiagnostics.clientErrors.length" class="space-y-1 pt-1 border-t border-default/60">
              <p class="text-xs text-muted">
                Client errors ({{ editingDiagnostics.clientErrors.length }})
              </p>
              <pre class="max-h-36 overflow-auto rounded bg-muted/60 p-2 text-xs font-mono text-default whitespace-pre-wrap break-all">{{ editingDiagnostics.clientErrors.join('\n') }}</pre>
            </div>
          </div>

          <!-- Reporter-facing -->
          <div class="space-y-3">
            <UFormField label="Status">
              <UiSelect v-model="draft.status" :items="statusItems" value-key="value" class="w-full" aria-label="Feedback status" />
            </UFormField>
            <UFormField label="Resolution note" hint="Visible to the reporter in their feedback history">
              <UTextarea
                v-model="draft.resolutionNote"
                :rows="3"
                :maxlength="1000"
                placeholder="Short user-facing summary of what shipped or how it was resolved"
                class="w-full"
                @keydown="onSaveShortcut"
              />
            </UFormField>
            <div class="rounded-lg bg-elevated px-3 py-2 space-y-1">
              <div class="flex items-center justify-between gap-2 text-xs text-muted">
                <span>Reporter sees</span>
                <UBadge variant="subtle" :color="resolutionBadgeColor(reporterResolution)">
                  {{ reporterResolutionLabel }}
                </UBadge>
              </div>
              <p v-if="reporterNotePreview" class="text-xs text-default whitespace-pre-wrap break-words">
                {{ reporterNotePreview }}
              </p>
              <p v-else class="text-xs text-muted">
                {{ draft.status === 'fixed' || draft.status === 'replied' ? 'No note yet. Add a short note so the user knows what changed.' : 'Status badge only until you add a resolution note.' }}
              </p>
            </div>
            <div class="rounded-lg border border-default bg-elevated px-3 py-2.5">
              <UCheckbox
                :model-value="draft.notifyReporter"
                :disabled="!canNotifyReporter"
                :label="editingReporterEmail ? `Email reporter (${editingReporterEmail})` : 'Email reporter'"
                :description="!editingReporterEmail
                  ? 'No email address on file for this submission.'
                  : (draft.status !== 'fixed' && draft.status !== 'replied')
                    ? 'Available when status is fixed or replied.'
                    : 'Sends a short update with your resolution note from harlan@harlanzw.com.'"
                @update:model-value="val => { notifyTouched = true; draft.notifyReporter = val === true }"
              />
            </div>
          </div>

          <!-- Internal only -->
          <div class="space-y-3 border-t border-default pt-4">
            <div class="flex items-center justify-between gap-2 text-xs text-muted">
              <span class="font-medium">Internal only</span>
              <span>Never shown to the reporter</span>
            </div>
            <UFormField label="Internal triage note" :hint="draft.status === 'ignored' ? 'Required for ignored' : 'Private operator note'">
              <UTextarea v-model="draft.triageNote" :rows="2" :maxlength="1000" class="w-full" @keydown="onSaveShortcut" />
            </UFormField>
            <UFormField label="Fix ref" hint="PR number or commit">
              <UiInput v-model="draft.fixRef" :maxlength="200" placeholder="#123" class="w-full" />
            </UFormField>
          </div>

          <p v-if="saveError" role="alert" class="text-sm text-error">
            {{ saveError }}
          </p>
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs text-muted">Cmd/Ctrl+Enter to save</span>
            <div class="flex items-center gap-2">
              <UButton type="button" variant="ghost" color="neutral" :disabled="saving" @click="editing = null">
                Cancel
              </UButton>
              <UButton type="submit" :loading="saving">
                Save
              </UButton>
            </div>
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>
