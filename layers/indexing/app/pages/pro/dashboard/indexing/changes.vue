<script setup lang="ts">
import FleetIndexingPortfolio from '#layers/indexing/app/internal/components/fleet/FleetIndexingPortfolio.vue'

definePageMeta({
  layout: 'pro-dashboard',
  title: 'Indexing',
  icon: 'i-ph-list-checks-duotone',
})

useSeoMeta({ title: 'Indexing changes' })
</script>

<template>
  <FleetIndexingPortfolio tab="changes" />
</template>
