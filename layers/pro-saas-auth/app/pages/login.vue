<script setup lang="ts">
import type { AuthProviderId } from '#layers/pro-saas-auth/shared/types/auth'
import { useOpeningProvider } from '#layers/pro-saas-auth/app/composables/useOpeningProvider'
import { safeAuthRedirect } from '#layers/pro-saas-auth/shared/utils/auth-redirect'

definePageMeta({
  layout: 'auth',
  pageTransition: { name: 'auth-content', mode: 'out-in' },
})

const { loggedIn, fetch: fetchSession } = useUserSession()
await fetchSession()

const { features } = useProSaasFeatures()
const googleEnabled = computed(() => features.value.googleSignIn)
const githubEnabled = computed(() => features.value.githubSignIn)

const route = useRoute()

const redirectTarget = computed(() => safeAuthRedirect(route.query.redirect))

if (loggedIn.value)
  await navigateTo(redirectTarget.value ?? '/pro/dashboard', { replace: true })

const error = computed(() => route.query.error as string | undefined)
const conflictProvider = computed(() => route.query.provider as AuthProviderId | undefined)
const conflictEmail = computed(() => route.query.email as string | undefined)

const noAccountFound = computed(() => error.value === 'no_account')
const conflictError = computed(() => error.value === 'use_existing_provider' && !!conflictProvider.value)
const emailNotVerified = computed(() => error.value === 'email_not_verified')
const emailLookupFailed = computed(() => error.value === 'email_lookup_failed')
// The refusing provider, when the callback named one.
const refusingProvider = computed(() => {
  if (conflictProvider.value === 'google')
    return 'Google'
  if (conflictProvider.value === 'github')
    return 'GitHub'
  return null
})

const errorVariant = computed<'no_account' | 'conflict' | 'email_not_verified' | 'email_lookup_failed' | 'generic' | null>(() => {
  if (!error.value)
    return null
  if (noAccountFound.value)
    return 'no_account'
  if (conflictError.value)
    return 'conflict'
  if (emailNotVerified.value)
    return 'email_not_verified'
  if (emailLookupFailed.value)
    return 'email_lookup_failed'
  return 'generic'
})

const errorTitle = computed(() => {
  if (noAccountFound.value)
    return 'No account found'
  if (conflictError.value)
    return 'Account exists with another sign-in method'
  if (emailNotVerified.value)
    return refusingProvider.value ? `Verify your email with ${refusingProvider.value} first` : 'Verify your email first'
  if (emailLookupFailed.value)
    return 'We could not check your email'
  if (error.value)
    return 'Sign in failed'
  return undefined
})

const errorDescription = computed(() => {
  if (noAccountFound.value)
    return undefined
  if (conflictError.value) {
    const provider = conflictProvider.value === 'google' ? 'Google' : 'GitHub'
    const emailNote = conflictEmail.value ? `Your account at ${conflictEmail.value} signs in with ${provider}.` : `Your account signs in with ${provider}.`
    return `${emailNote} Continue with ${provider} to access it.`
  }
  if (emailNotVerified.value) {
    const provider = refusingProvider.value ?? 'Your sign-in provider'
    return `${provider} reports that your email is not verified. Sign-in needs a verified email to keep your account and team invitations safe. Verify it, then try again.`
  }
  if (emailLookupFailed.value) {
    const provider = refusingProvider.value ?? 'Your sign-in provider'
    return `${provider} did not answer our email check, so sign-in stopped. This is usually temporary. Try again in a minute.`
  }
  // Raw provider failures (config errors, network errors) arrive as free text.
  if (error.value)
    return error.value
  return undefined
})

const lastProvider = ref<AuthProviderId | null>(null)
const LAST_PROVIDER_KEY = 'nuxtseo:auth:last-provider'
onMounted(() => {
  const stored = localStorage.getItem(LAST_PROVIDER_KEY)
  if (stored === 'github' || stored === 'google')
    lastProvider.value = stored
})

function buildHref(provider: AuthProviderId, source?: string): string {
  const params: string[] = []
  const target = redirectTarget.value
  if (target)
    params.push(`redirect=${encodeURIComponent(target)}`)
  if (source)
    params.push(`source=${source}`)
  return `/auth/${provider}${params.length ? `?${params.join('&')}` : ''}`
}

function rememberProvider(provider: AuthProviderId) {
  try {
    localStorage.setItem(LAST_PROVIDER_KEY, provider)
  }
  catch {
    // Browser storage can be unavailable; remembering the provider is optional.
  }
}

interface ProviderButton {
  id: AuthProviderId
  label: string
  icon: `i-${string}`
  enabled: boolean
}

const providerButtons = computed<ProviderButton[]>(() => {
  // Google leads. It is the identity that also reaches Search Console, so a
  // GitHub-only account has more setup ahead of it than a Google one.
  const all: ProviderButton[] = [
    { id: 'google', label: 'Sign in with Google', icon: 'i-simple-icons-google', enabled: googleEnabled.value },
    { id: 'github', label: 'Sign in with GitHub', icon: 'i-simple-icons-github', enabled: githubEnabled.value },
  ]
  const enabled = all.filter(p => p.enabled)
  if (!lastProvider.value)
    return enabled
  // Promote last-used to the top.
  return [...enabled.filter(p => p.id === lastProvider.value), ...enabled.filter(p => p.id !== lastProvider.value)]
})

const { openingProvider, markOpening } = useOpeningProvider()

function openProvider(event: MouseEvent, provider: AuthProviderId) {
  rememberProvider(provider)
  markOpening(event, provider)
}

interface SignInLink {
  id: AuthProviderId
  name: string
  label: string
  icon: `i-${string}`
  href: string
  testId?: string
}

const PROVIDER_NAMES: Record<AuthProviderId, string> = { google: 'Google', github: 'GitHub' }

const signInLinks = computed<SignInLink[]>(() => {
  // The conflict state shows only the provider that owns the account.
  if (errorVariant.value === 'conflict' && conflictProvider.value) {
    const id = conflictProvider.value === 'google' ? 'google' : 'github'
    return [{
      id: conflictProvider.value,
      name: PROVIDER_NAMES[id],
      label: `Continue with ${PROVIDER_NAMES[id]}`,
      icon: id === 'google' ? 'i-simple-icons-google' : 'i-simple-icons-github',
      href: buildHref(conflictProvider.value),
    }]
  }
  if (errorVariant.value === 'no_account') {
    return providerButtons.value.map(p => ({
      id: p.id,
      name: PROVIDER_NAMES[p.id],
      label: `Create with ${PROVIDER_NAMES[p.id]}`,
      icon: p.icon,
      href: buildHref(p.id, 'pro-free'),
    }))
  }
  return providerButtons.value.map(p => ({
    id: p.id,
    name: PROVIDER_NAMES[p.id],
    label: p.label,
    icon: p.icon,
    href: buildHref(p.id),
    testId: `${p.id}-signin-btn`,
  }))
})
const showLastUsed = computed(() => !openingProvider.value
  && errorVariant.value !== 'conflict' && errorVariant.value !== 'no_account' && providerButtons.value.length > 1)

useRobotsRule(false)
useSeoMeta({
  title: 'Sign in',
  description: 'Sign in to your Request Indexing account.',
})
</script>

<template>
  <div
    data-testid="login-page"
    class="w-full max-w-[22rem]"
    :data-auth-opening="openingProvider || undefined"
    :data-auth-message="errorVariant || undefined"
  >
    <h1 class="text-center font-title text-4xl font-bold leading-[1.05] tracking-[-0.04em] text-highlighted min-[360px]:text-[2.5rem] sm:-mx-16 sm:text-6xl">
      Welcome back
    </h1>

    <ProAlert
      v-if="errorVariant"
      data-testid="login-error"
      :color="errorVariant === 'conflict' ? 'warning' : 'error'"
      :icon="errorVariant === 'conflict' ? 'i-lucide-shield-check' : undefined"
      :title="errorTitle"
      :description="errorDescription"
      class="mt-7"
    >
      <p v-if="errorVariant === 'no_account'" class="text-muted mt-0.5">
        <span class="font-medium text-highlighted">Sign in with Google</span> to create one.
      </p>
    </ProAlert>

    <div class="flex flex-col gap-3" :class="errorVariant ? 'mt-5' : 'mt-9'">
      <!-- An opening link keeps its href: removing it during the click would
           cancel the navigation. Only pointer events stop. -->
      <div
        v-for="(link, idx) in signInLinks"
        :key="link.id"
        class="relative transition-opacity"
        :class="{ 'pointer-events-none': openingProvider, 'opacity-50': openingProvider && openingProvider !== link.id }"
      >
        <UiButton
          :data-testid="link.testId"
          :to="link.href"
          external
          :purpose="idx === 0 ? 'cta' : 'secondary'"
          intensity="subtle"
          size="lg"
          block
          class="min-h-12 text-base"
          :aria-busy="openingProvider === link.id || undefined"
          @click="openProvider($event, link.id)"
        >
          <template #leading>
            <UiIcon
              :name="openingProvider === link.id ? 'loading' : link.icon"
              class="size-[18px] shrink-0"
              aria-hidden="true"
            />
          </template>
          {{ openingProvider === link.id ? `Opening ${link.name}…` : link.label }}
        </UiButton>
        <UBadge
          v-if="showLastUsed && idx === 0 && lastProvider === link.id"
          color="neutral"
          variant="outline"
          size="xs"
          class="absolute -top-2 right-3"
        >
          Last used
        </UBadge>
      </div>
      <ULink
        v-if="errorVariant === 'conflict'"
        :to="{ query: {} }"
        class="inline-flex min-h-11 items-center justify-center text-sm text-muted transition-colors hover:text-highlighted"
      >
        This isn't my account
      </ULink>
    </div>

    <p class="mt-4 flex flex-col items-center justify-center gap-x-1.5 text-sm text-muted sm:-mx-16 sm:flex-row">
      New to Request Indexing?
      <ULink to="/pro/onboarding" class="inline-flex min-h-11 items-center font-medium text-highlighted transition-colors hover:text-primary">
        Create your free account
      </ULink>
    </p>
  </div>
</template>
