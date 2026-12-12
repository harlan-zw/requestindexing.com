<script setup lang="ts">
import { WEBMASTER_TOOLS } from '@nuxtseo/pro-search/shared/navigation'

definePageMeta({ layout: 'pro-dashboard', title: WEBMASTER_TOOLS.label, icon: WEBMASTER_TOOLS.icon })

const route = useRoute()
await navigateTo({ path: '/pro/dashboard/webmaster-tools/overview', query: route.query }, { replace: true })
</script>

<template>
  <div />
</template>
