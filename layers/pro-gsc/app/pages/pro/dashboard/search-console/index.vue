<script setup lang="ts">
definePageMeta({ layout: 'pro-dashboard', title: 'Search Console', icon: 'google' })

const route = useRoute()
await navigateTo({ path: '/pro/dashboard/search-console/overview', query: route.query }, { replace: true })
</script>

<template>
  <div />
</template>
