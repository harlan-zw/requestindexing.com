<script lang="ts" setup>
definePageMeta({
  layout: 'default',
})

const { data: guides } = await useAsyncData('all-guides', async () => {
  const items = await queryCollection('guides')
    .select('path', 'title', 'description', 'icon', 'navigation')
    .all()
  return items.slice().sort((a, b) => {
    const ao = getNavigationOrder(a)
    const bo = getNavigationOrder(b)
    return ao - bo
  })
})

function getNavigationOrder(item: unknown): number {
  if (!item || typeof item !== 'object' || !('navigation' in item))
    return Number.POSITIVE_INFINITY
  const navigation = item.navigation
  if (!navigation || typeof navigation !== 'object' || !('order' in navigation))
    return Number.POSITIVE_INFINITY
  return typeof navigation.order === 'number' ? navigation.order : Number.POSITIVE_INFINITY
}

useSeoMeta({
  title: 'Indexing Guides',
  description: 'Check why pages are not indexed, request indexing in Search Console, set up IndexNow, and use the Google Indexing API where supported.',
})

defineOgImage('Page', {
  headline: 'Guides',
  title: 'Indexing Guides',
  description: 'Search Console URL Inspection, indexing reasons, IndexNow, and the Google Indexing API.',
})

useSchemaOrg([
  defineWebPage({
    '@type': 'CollectionPage',
    'name': 'Indexing Guides',
    'description': 'Check why pages are not indexed, request indexing in Search Console, set up IndexNow, and use the Google Indexing API where supported.',
  }),
])
</script>

<template>
  <div>
    <UPageHero
      as="section"
      title="Indexing guides"
      description="Check why pages are not indexed, request indexing in Search Console, set up IndexNow, and use the Google Indexing API where supported."
      :ui="{
        container: 'max-w-7xl py-16 sm:py-24 lg:py-32 gap-8 sm:gap-16',
        title: 'font-title text-3xl sm:text-4xl lg:text-5xl',
        description: 'text-base sm:text-lg',
      }"
    >
      <UPageGrid>
        <UPageCard
          v-for="guide in guides"
          :key="guide.path"
          :title="guide.title"
          :description="guide.description"
          :icon="(guide.icon as string) || 'i-heroicons-document-text'"
          :to="guide.path"
          spotlight
          spotlight-color="primary"
          variant="outline"
        >
          <template v-if="guide.path === '/request-indexing-google-search-console'" #badge>
            <UBadge color="primary" variant="subtle" size="sm">
              Start here
            </UBadge>
          </template>
        </UPageCard>
      </UPageGrid>
    </UPageHero>
  </div>
</template>
