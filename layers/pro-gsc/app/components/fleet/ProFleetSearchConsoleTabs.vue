<script setup lang="ts">
const route = useRoute()

function tabTo(path: string) {
  const query: Record<string, string> = {}
  for (const key of ['period', 'compare'] as const) {
    const val = route.query[key]
    if (typeof val === 'string' && val)
      query[key] = val
  }
  return Object.keys(query).length ? { path, query } : path
}

const tabs = computed(() => [
  { label: 'Performance', to: tabTo('/pro/dashboard/search-console/overview') },
  { label: 'Queries', to: tabTo('/pro/dashboard/search-console/queries') },
  { label: 'Pages', to: tabTo('/pro/dashboard/search-console/pages') },
  { label: 'Countries', to: tabTo('/pro/dashboard/search-console/countries') },
])
</script>

<template>
  <UiTabs
    kind="page"
    :links="tabs"
    aria-label="Search Console views"
  />
</template>
