<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { UiAlert, UiButton } from '#components'
import { readSiteRouteId } from '#layers/pro-saas/shared/site-lookup'
import { useProGscStatus } from '../../composables/useProGscStatus'

const { message } = defineProps<{ message: string }>()

const route = useRoute()
const siteId = computed(() => readSiteRouteId(route.params) ?? '')
const { data: sync, hasError: statusError } = useProGscStatus(siteId)

function isCalendarDate(value: string | null): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false
  const time = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

const availableHref = computed(() => {
  const status = sync.value
  if (statusError.value || !status?.queryable || status.permissionLost)
    return undefined
  const { oldestDate, newestDate } = status
  if (!isCalendarDate(oldestDate) || !isCalendarDate(newestDate) || oldestDate > newestDate)
    return undefined
  const period = `custom:${oldestDate}:${newestDate}`
  if (route.query.period === period && route.query.compare === 'none')
    return undefined
  return {
    path: route.path,
    query: { ...route.query, period, compare: 'none' },
  }
})
</script>

<template>
  <UiAlert status="error" :title="message">
    <template v-if="availableHref" #action>
      <UiButton size="xs" purpose="secondary" :to="availableHref">
        View available dates
      </UiButton>
    </template>
  </UiAlert>
</template>
