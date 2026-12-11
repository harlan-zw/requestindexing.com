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
  { label: 'Performance', to: tabTo('/pro/dashboard/webmaster-tools/overview') },
  { label: 'Queries', to: tabTo('/pro/dashboard/webmaster-tools/queries') },
  { label: 'Pages', to: tabTo('/pro/dashboard/webmaster-tools/pages') },
])
</script>

<template>
  <UiTabs
    kind="page"
    :links="tabs"
    aria-label="Bing Webmaster Tools views"
  />
</template>
