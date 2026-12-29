<script setup lang="ts">
import type { GscdumpV1OperationResponse } from '@gscdump/sdk/v1'
import type { IndexingSite } from '@nuxtseo/pro-indexing/shared/source'
import IndexingSubmissionsCard from '@nuxtseo/pro-indexing/app/components/IndexingSubmissionsCard.vue'
import { useIndexNowConnection, useSubmissionWindowRefresh } from '#layers/indexing/app/composables/useSiteSubmissions'
import IndexNowAutomaticSending from '#layers/indexing/app/internal/components/indexing/IndexNowAutomaticSending.vue'
import { resolveSitemapEmptyState } from '#layers/indexing/app/utils/sitemap-empty-state'
import { assessSubmissionPreviewRisk } from '#layers/indexing/shared/submission-preview-risk'
import { SUBMISSIONS_COPY } from '#layers/indexing/shared/submissions-copy'
import { expandProSiteRoute, proSiteFeatureManifest } from '#layers/pro-features/shared/manifest'
import ProSiteSourceHealthBanner from '#layers/pro-gsc/app/components/pro/ProSiteSourceHealthBanner.vue'
import { useProGscdumpSitemapSubmission } from '#layers/pro-gsc/app/composables/useProGscdump'

definePageMeta({
  proTab: { feature: 'indexing', label: 'Submissions', icon: 'i-ph-paper-plane-tilt-duotone', order: 5 },
  title: 'Submissions',
})

// Every Submission of one Site, on every channel, and its sitemap submission.
// The shared Submissions card (`@nuxtseo/pro-indexing`) leads: what was sent,
// what each engine's receipt says, and what Google reported afterwards. The
// two channel pages below hold the actions. Each URL's own timeline is on the
// URLs page, in the URL's detail.
const { siteId, siteName, gscdumpSiteId, site, hold, gscData, gscStatusError, isLifecycleSettled, refreshGscStatus } = useSite('Submissions')
const teamSiteUrls = useTeamSiteUrls(() => site.value?.teamId)
const engineId = computed(() => gscdumpSiteId.value ?? undefined)
const { isAdmin } = useCaller()
const teamPolicy = useTeamPolicy(() => site.value?.teamId)
const canWrite = computed(() => isAdmin.value || teamPolicy.can('write-data'))

const isPreviewSite = computed(() => {
  const url = site.value?.url || (siteName.value && siteName.value !== 'Site' ? `https://${siteName.value}/` : '')
  return Boolean(url && assessSubmissionPreviewRisk(url, teamSiteUrls.value).risky)
})

const indexingSite = computed<IndexingSite | null>(() => siteId.value
  ? { id: siteId.value, ref: siteId.value, label: siteName.value, url: site.value?.url ?? null, dataId: gscdumpSiteId.value ?? null, preview: isPreviewSite.value }
  : null)

const indexNowConnection = useIndexNowConnection(engineId)
const refreshSubmissionWindow = useSubmissionWindowRefresh(indexingSite)
const sitemapSubmission = useProGscdumpSitemapSubmission(engineId)

const route = (id: keyof typeof proSiteFeatureManifest) => computed(() => expandProSiteRoute(proSiteFeatureManifest[id].route, siteId.value))
const googleRoute = route('indexing.submit')
const indexNowRoute = route('indexing.indexnow')
const sitemapsRoute = route('indexing.sitemaps')

const indexNowKey = computed(() => {
  const connection = indexNowConnection.data.value
  if (!connection)
    return null
  if (connection._tag === 'disconnected')
    return { label: SUBMISSIONS_COPY.indexNowNoKey, verified: false }
  return connection._tag === 'connected'
    ? { label: SUBMISSIONS_COPY.indexNowVerified, verified: true }
    : { label: SUBMISSIONS_COPY.indexNowVerify, verified: false }
})

// The switch writes the connection; the card's summary reads it through the
// Site's receipt window, so that read refreshes too.
async function onAutomaticChanged(connection: GscdumpV1OperationResponse<'partner.sites.indexing.indexnow.connection.get'>['data']) {
  indexNowConnection.data.value = connection
  await refreshSubmissionWindow()
}

const indexNowHealth = computed(() => {
  if (indexNowConnection.error.value)
    return { status: 'error' as const }
  const connection = indexNowConnection.data.value
  if (!connection)
    return { status: 'loading' as const }
  return {
    status: 'loaded' as const,
    connectionTag: connection._tag,
    verifiedAt: connection._tag === 'connected' ? connection.verifiedAt : null,
    keyLocation: connection._tag === 'disconnected' ? null : connection.keyLocation,
    automaticSendingOn: connection._tag === 'connected' && connection.automaticSending._tag === 'on',
    automaticSendingSince: connection._tag === 'connected' && connection.automaticSending._tag === 'on' ? connection.automaticSending.since : null,
    hasLastAutomaticCheck: connection._tag === 'connected' && connection.automaticSending._tag === 'on' && connection.automaticSending.lastCheck !== null,
  }
})

const submissionsReturnTo = computed(() => `/pro/dashboard/sites/${siteId.value}/indexing/submissions`)

function refreshSourceHealth() {
  void refreshGscStatus?.()
  void indexNowConnection.refresh()
}

const sitemapState = computed(() => resolveSitemapEmptyState({
  submission: sitemapSubmission.data.value ?? null,
  result: null,
  pending: !sitemapSubmission.data.value && !sitemapSubmission.error.value,
  unavailable: !!sitemapSubmission.error.value,
  canSubmit: canWrite.value,
  discovery: 'settled',
}))
</script>

<template>
  <ProPageStates>
    <ProPageZone tier="primary" first>
      <ProSiteSourceHealthBanner
        source="indexnow"
        :site-id="siteId"
        :site="site"
        :gscdump-site-id="gscdumpSiteId ?? null"
        :gsc-data="gscData ?? null"
        :gsc-status-error="Boolean(gscStatusError)"
        :is-lifecycle-settled="isLifecycleSettled ?? true"
        :hold="hold ?? null"
        :index-now="indexNowHealth"
        :return-to="submissionsReturnTo"
        :suppress="['unlinked', 'empty', 'waiting', 'read_failed']"
        class="mb-6"
        @refresh="refreshSourceHealth"
      />
      <UiCard v-if="!engineId" size="lg">
        <p class="text-base text-muted">
          {{ SUBMISSIONS_COPY.missingSite }}
        </p>
      </UiCard>
      <IndexingSubmissionsCard v-else :site="indexingSite">
        <template #automatic>
          <IndexNowAutomaticSending
            v-if="indexNowConnection.data.value && indexNowConnection.data.value._tag !== 'disconnected'"
            bare
            :connection="indexNowConnection.data.value"
            :engine-site-id="engineId"
            :can-write="canWrite"
            :prevent-turn-on="isPreviewSite"
            @updated="onAutomaticChanged"
          />
        </template>
      </IndexingSubmissionsCard>
    </ProPageZone>

    <ProPageZone tier="secondary">
      <div class="grid gap-4 lg:grid-cols-3">
        <UiCard :title="SUBMISSIONS_COPY.channelHeadings.google" variant="subtle" size="sm">
          <div class="flex h-full flex-col gap-2 text-sm">
            <UiButton :to="googleRoute" purpose="link" trailing-icon="next" class="mt-auto min-h-11 self-start">
              {{ SUBMISSIONS_COPY.googleLink }}
            </UiButton>
          </div>
        </UiCard>

        <UiCard :title="SUBMISSIONS_COPY.channelHeadings.indexnow" variant="subtle" size="sm">
          <div class="flex h-full flex-col gap-2 text-sm">
            <template v-if="engineId && indexNowConnection.error.value">
              <p class="text-error">
                {{ SUBMISSIONS_COPY.indexNowReadFailure }}
              </p>
              <UiButton purpose="secondary" class="min-h-11 self-start" @click="indexNowConnection.refresh()">
                {{ SUBMISSIONS_COPY.retry }}
              </UiButton>
            </template>
            <UiSkeleton v-else-if="engineId && !indexNowKey" :lines="1" :base="160" :range="60" />
            <template v-else-if="indexNowKey">
              <UBadge v-if="indexNowKey.verified" color="neutral" variant="subtle" class="self-start">
                {{ indexNowKey.label }}
              </UBadge>
              <p v-else class="text-default">
                {{ indexNowKey.label }}
              </p>
            </template>
            <UiButton :to="indexNowRoute" purpose="link" trailing-icon="next" class="mt-auto min-h-11 self-start">
              {{ SUBMISSIONS_COPY.indexNowLink }}
            </UiButton>
          </div>
        </UiCard>

        <UiCard :title="SUBMISSIONS_COPY.channelHeadings.sitemap" variant="subtle" size="sm">
          <div class="flex h-full flex-col gap-2 text-sm">
            <UiSkeleton v-if="engineId && sitemapState._tag === 'checking'" :lines="2" :base="160" :range="60" />
            <template v-else-if="engineId && sitemapState._tag !== 'checking'">
              <p class="text-default">
                {{ sitemapState.title }}
              </p>
              <p class="text-muted">
                {{ sitemapState.description }}
              </p>
            </template>
            <UiButton :to="sitemapsRoute" purpose="link" trailing-icon="next" class="mt-auto min-h-11 self-start">
              {{ SUBMISSIONS_COPY.sitemapLink }}
            </UiButton>
          </div>
        </UiCard>
      </div>
    </ProPageZone>
  </ProPageStates>
</template>
