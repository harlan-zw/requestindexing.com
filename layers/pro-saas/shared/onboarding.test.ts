import type { GscConnection } from './onboarding'
import { evaluateOnboardingSteps, REQUEST_HONOUR, resolveOnboarding } from '@nuxtseo/pro-shell/shared/onboarding'
import { describe, expect, it } from 'vitest'
import { safeAuthRedirect } from '#layers/pro-saas-auth/shared/utils/auth-redirect'
import {
  DASHBOARD_CARD_STEPS,
  FIRST_RUN_STEPS,
  gscCallbackErrorRedirect,
  hasUsableGoogleGrant,
  ONBOARDING_ROUTE,
  onboardingConnectReturnTo,
  parseOnboardingCompletedFlag,
  parseOnboardingStep,
  resolveGscConnection,
  resolveOnboardingCompletion,
  resolveOnboardingGate,
  resolveOnboardingResumeStep,
} from './onboarding'

const CONNECTED: GscConnection = { _tag: 'Connected' }
const NOT_CONNECTED: GscConnection = { _tag: 'NotConnected' }
const SCOPE_MISSING: GscConnection = { _tag: 'ScopeMissing' }
const RECONNECT_REQUIRED: GscConnection = { _tag: 'ReconnectRequired' }

describe('resolveGscConnection', () => {
  it('reads a gscdump credential as connected', () => {
    expect(resolveGscConnection({ gscdumpConnected: true, accountStatus: null, error: undefined })).toEqual(CONNECTED)
    expect(resolveGscConnection({ gscdumpConnected: false, accountStatus: null, error: undefined })).toEqual(NOT_CONNECTED)
  })

  it('lets a scope-missing callback outrank a stored credential', () => {
    // An account from an earlier grant keeps its gscdump key, but the grant
    // Google just returned has no Search Console scope.
    expect(resolveGscConnection({ gscdumpConnected: true, accountStatus: null, error: 'gsc_scope_missing' })).toEqual(SCOPE_MISSING)
    expect(resolveGscConnection({ gscdumpConnected: false, accountStatus: null, error: 'gsc_scope_missing' })).toEqual(SCOPE_MISSING)
  })

  it('reads gscdump\'s scope_missing as ScopeMissing for a returning user', () => {
    // No callback marker: the user signed in again days later. The key from the
    // earlier grant is still stored, but gscdump knows the grant is unusable.
    expect(resolveGscConnection({ gscdumpConnected: true, accountStatus: 'scope_missing', error: undefined })).toEqual(SCOPE_MISSING)
  })

  it.each(['ready', 'db_provisioning'] as const)('keeps a stored credential connected when gscdump reports %s', (accountStatus) => {
    expect(resolveGscConnection({ gscdumpConnected: true, accountStatus, error: undefined })).toEqual(CONNECTED)
  })

  it.each(['reauth_required', 'refresh_missing'] as const)('reads a stored credential as reconnect-required when gscdump reports %s', (accountStatus) => {
    expect(resolveGscConnection({ gscdumpConnected: true, accountStatus, error: undefined })).toEqual(RECONNECT_REQUIRED)
    expect(resolveGscConnection({ gscdumpConnected: false, accountStatus, error: undefined })).toEqual(NOT_CONNECTED)
  })

  it('reads a stored credential as not connected when gscdump reports disconnected', () => {
    // The wizard then offers Connect again, and finishing agrees with it.
    expect(resolveGscConnection({ gscdumpConnected: true, accountStatus: 'disconnected', error: undefined })).toEqual(NOT_CONNECTED)
  })

  it('keeps a connected account connected when a later step-up returns cancelled', () => {
    expect(resolveGscConnection({ gscdumpConnected: true, accountStatus: null, error: 'gsc_connect_cancelled' })).toEqual(CONNECTED)
  })
})

describe('gscCallbackErrorRedirect', () => {
  it('sends a wizard return back to the connect step', () => {
    expect(gscCallbackErrorRedirect('/pro/dashboard/onboarding?step=sites', 'gsc_scope_missing'))
      .toBe('/pro/dashboard/onboarding?step=connect&error=gsc_scope_missing')
    expect(gscCallbackErrorRedirect('/pro/dashboard/onboarding?step=sites', 'gsc_connect_cancelled'))
      .toBe('/pro/dashboard/onboarding?step=connect&error=gsc_connect_cancelled')
  })

  it('keeps any other return page and marks it', () => {
    expect(gscCallbackErrorRedirect('/pro/dashboard/account', 'gsc_scope_missing'))
      .toBe('/pro/dashboard/account?error=gsc_scope_missing')
    expect(gscCallbackErrorRedirect('/pro/dashboard/sites/s_1?tab=pages#top', 'gsc_connect_failed'))
      .toBe('/pro/dashboard/sites/s_1?tab=pages&error=gsc_connect_failed#top')
  })

  it('replaces an earlier error instead of stacking a second one', () => {
    expect(gscCallbackErrorRedirect('/pro/dashboard?error=gsc_connect_failed', 'gsc_scope_missing'))
      .toBe('/pro/dashboard?error=gsc_scope_missing')
  })

  it('falls back to the dashboard when there is no return page', () => {
    expect(gscCallbackErrorRedirect(undefined, 'gsc_connect_cancelled')).toBe('/pro/dashboard?error=gsc_connect_cancelled')
  })
})

describe('onboardingConnectReturnTo', () => {
  it('carries the chosen agent through the Google round trip', () => {
    // The connect route stores the return page through safeAuthRedirect.
    expect(safeAuthRedirect(onboardingConnectReturnTo('claude'))).toBe('/pro/dashboard/onboarding?step=sites&agent=claude')
    expect(safeAuthRedirect(onboardingConnectReturnTo(null))).toBe('/pro/dashboard/onboarding?step=sites')
  })

  it('keeps the chosen agent when Google returns no grant', () => {
    expect(gscCallbackErrorRedirect(onboardingConnectReturnTo('coding-agent'), 'gsc_connect_cancelled'))
      .toBe('/pro/dashboard/onboarding?step=connect&agent=coding-agent&error=gsc_connect_cancelled')
  })
})

describe('resolveOnboardingResumeStep', () => {
  it('starts at connect while nothing has been done', () => {
    expect(resolveOnboardingResumeStep({ gsc: NOT_CONNECTED, hasSites: false })).toBe('connect')
  })

  it('resumes at sites once Google is connected and no site exists', () => {
    expect(resolveOnboardingResumeStep({ gsc: CONNECTED, hasSites: false })).toBe('sites')
  })

  it('resumes at connect when Google returned no Search Console scope', () => {
    expect(resolveOnboardingResumeStep({ gsc: SCOPE_MISSING, hasSites: false })).toBe('connect')
  })

  it('resumes at sync once a site exists, connected to Google or not', () => {
    expect(resolveOnboardingResumeStep({ gsc: CONNECTED, hasSites: true })).toBe('sync')
    expect(resolveOnboardingResumeStep({ gsc: NOT_CONNECTED, hasSites: true })).toBe('sync')
  })
})

// The wizard's rules now live in its registered steps, and the shell's
// resolver applies them. These read the steps through that resolver, as the
// page and the gate do.
function resolveFirstRun(ctx: { gsc: GscConnection, hasSites: boolean, connectBlocked?: boolean }, requested: string | null = null) {
  return resolveOnboarding({
    steps: evaluateOnboardingSteps(FIRST_RUN_STEPS, { connectBlocked: false, ...ctx }),
    requested,
    policy: REQUEST_HONOUR,
  })
}

function current(ctx: Parameters<typeof resolveFirstRun>[0], requested: string | null = null) {
  const resolution = resolveFirstRun(ctx, requested)
  if (resolution._tag !== 'Current')
    throw new Error(`expected a current step, got ${resolution._tag}`)
  return resolution
}

describe('first-run steps', () => {
  it('offers no skip on the connect step: Connect Google is required', () => {
    // Harlan's call on 2026-11-19: 16 of 34 signups who never connected left
    // through this skip, onto an empty dashboard, and none signed in again.
    for (const gsc of [NOT_CONNECTED, SCOPE_MISSING, RECONNECT_REQUIRED, CONNECTED])
      expect(current({ gsc, hasSites: false }, 'connect').skip).toBeNull()
  })

  it('offers the sites skip once connecting is blocked and no site exists, for a connected account only', () => {
    // A gscdump outage or a full Free allowance must not trap the user here.
    expect(current({ gsc: CONNECTED, hasSites: false, connectBlocked: true }, 'sites').current.skippable).toBe(true)
    expect(current({ gsc: CONNECTED, hasSites: false, connectBlocked: false }, 'sites').current.skippable).toBe(false)
    expect(current({ gsc: CONNECTED, hasSites: true, connectBlocked: true }, 'sites').current.skippable).toBe(false)
    // A link straight to the sites step must not become the old skip.
    for (const gsc of [NOT_CONNECTED, SCOPE_MISSING, RECONNECT_REQUIRED])
      expect(current({ gsc, hasSites: false, connectBlocked: true }, 'sites').current.skippable).toBe(false)
  })

  it('keeps every step in the rail and finishes from the last one', () => {
    const resolution = current({ gsc: NOT_CONNECTED, hasSites: true }, 'sync')
    expect(resolution.next).toEqual({ _tag: 'Finish' })
    expect(resolution.back).toBe('sites')
  })

  it('starts at Connect Google with no prior step, then moves through Sites to Finish setup', () => {
    const connect = current({ gsc: NOT_CONNECTED, hasSites: false })
    expect(connect.current.id).toBe('connect')
    expect(connect.index).toBe(0)
    expect(connect.back).toBeNull()
    expect(connect.next).toEqual({ _tag: 'Go', step: 'sites' })

    const sites = current({ gsc: CONNECTED, hasSites: false })
    expect(sites.current.id).toBe('sites')
    expect(sites.index).toBe(1)
    expect(sites.back).toBe('connect')
    expect(sites.next).toEqual({ _tag: 'Go', step: 'sync' })
  })

  it.each(['agent', 'help'] as const)('falls back cleanly to the active step when a bookmark requests removed %s step', (removedStep) => {
    expect(current({ gsc: NOT_CONNECTED, hasSites: false }, removedStep).current.id).toBe('connect')
    expect(current({ gsc: CONNECTED, hasSites: false }, removedStep).current.id).toBe('sites')
    expect(current({ gsc: CONNECTED, hasSites: true }, removedStep).current.id).toBe('sync')
  })

  it('shows a requested step as asked, even one the user already finished', () => {
    expect(current({ gsc: CONNECTED, hasSites: true }, 'connect').current.id).toBe('connect')
  })
})

describe('dashboard card steps', () => {
  function cardStep(gsc: GscConnection, hasSites: boolean): string | null {
    const resolution = resolveOnboarding({ steps: evaluateOnboardingSteps(DASHBOARD_CARD_STEPS, { gsc, hasSites, connectBlocked: false }), requested: null })
    return resolution._tag === 'Current' ? resolution.current.id : null
  }

  it('offers the first Site, then Search Console, then nothing', () => {
    expect(cardStep(NOT_CONNECTED, false)).toBe('connect-site')
    expect(cardStep(CONNECTED, false)).toBe('connect-site')
    expect(cardStep(NOT_CONNECTED, true)).toBe('connect-search-console')
    expect(cardStep(CONNECTED, true)).toBeNull()
  })

  it('leaves a missing scope or reconnect-required grant to the layout alert', () => {
    expect(cardStep(SCOPE_MISSING, true)).toBeNull()
    expect(cardStep(RECONNECT_REQUIRED, true)).toBeNull()
  })
})

describe('parseOnboardingStep', () => {
  it('accepts every declared step', () => {
    expect(parseOnboardingStep('connect')).toBe('connect')
    expect(parseOnboardingStep('sites')).toBe('sites')
    expect(parseOnboardingStep('sync')).toBe('sync')
  })

  it('rejects removed and unknown steps', () => {
    expect(parseOnboardingStep('agent')).toBeNull()
    expect(parseOnboardingStep('help')).toBeNull()
    expect(parseOnboardingStep('plan')).toBeNull()
    expect(parseOnboardingStep('')).toBeNull()
    expect(parseOnboardingStep(undefined)).toBeNull()
    expect(parseOnboardingStep(['sites'])).toBeNull()
  })
})

describe('resolveOnboardingGate', () => {
  const onboarded = {
    loggedIn: true,
    onboardingCompletedAt: '2026-09-01T00:00:00.000Z',
    gsc: CONNECTED,
    hasSites: true,
    sitesSkipped: false,
  }
  const halfway = {
    loggedIn: true,
    onboardingCompletedAt: null,
    gsc: CONNECTED,
    hasSites: false,
    sitesSkipped: false,
  }

  it('ignores every path outside the dashboard', () => {
    expect(resolveOnboardingGate({ ...halfway, path: '/' })).toEqual({ _tag: 'Allow' })
    expect(resolveOnboardingGate({ ...halfway, path: '/login' })).toEqual({ _tag: 'Allow' })
    expect(resolveOnboardingGate({ ...halfway, path: '/auth/google' })).toEqual({ _tag: 'Allow' })
  })

  it('leaves a signed-out visitor to the auth middleware', () => {
    expect(resolveOnboardingGate({ ...halfway, loggedIn: false, path: '/pro/dashboard' })).toEqual({ _tag: 'Allow' })
  })

  it('sends a half-onboarded user to the step they are up to', () => {
    expect(resolveOnboardingGate({ ...halfway, path: '/pro/dashboard' })).toEqual({
      _tag: 'Redirect',
      path: ONBOARDING_ROUTE,
      query: { step: 'sites' },
    })
  })

  it('does not send a user who already has a site back to the Google step', () => {
    expect(resolveOnboardingGate({ ...halfway, gsc: NOT_CONNECTED, hasSites: true, path: '/pro/dashboard' })).toEqual({
      _tag: 'Redirect',
      path: ONBOARDING_ROUTE,
      query: { step: 'sync' },
    })
  })

  it('keeps the account pages reachable during onboarding', () => {
    expect(resolveOnboardingGate({ ...halfway, path: '/pro/dashboard/account' })).toEqual({ _tag: 'Allow' })
    expect(resolveOnboardingGate({ ...halfway, path: '/account/billing' })).toEqual({ _tag: 'Allow' })
  })

  it.each([RECONNECT_REQUIRED, SCOPE_MISSING, CONNECTED])('keeps Integrations reachable during Google recovery with a Site ($_tag)', (gsc) => {
    const path = '/pro/dashboard/integrations'
    expect(resolveOnboardingGate({ ...halfway, hasSites: true, gsc, path })).toEqual({ _tag: 'Allow' })
  })

  it('keeps a first connection without a Site in setup', () => {
    expect(resolveOnboardingGate({ ...halfway, gsc: NOT_CONNECTED, path: '/pro/dashboard/integrations' })).toEqual({
      _tag: 'Redirect',
      path: ONBOARDING_ROUTE,
      query: { step: 'connect' },
    })
  })

  it('never redirects the wizard onto itself', () => {
    expect(resolveOnboardingGate({ ...halfway, path: ONBOARDING_ROUTE })).toEqual({ _tag: 'Allow' })
  })

  it('takes a finished user off the wizard', () => {
    expect(resolveOnboardingGate({ ...onboarded, path: ONBOARDING_ROUTE })).toEqual({
      _tag: 'Redirect',
      path: '/pro/dashboard',
    })
  })

  it('lets a user who skipped the sites step use the dashboard while setup stays open', () => {
    const skipped = { ...halfway, sitesSkipped: true }
    expect(resolveOnboardingGate({ ...skipped, path: '/pro/dashboard' })).toEqual({ _tag: 'Allow' })
    expect(resolveOnboardingGate({ ...skipped, path: '/pro/dashboard/sites/connect' })).toEqual({ _tag: 'Allow' })
  })

  it('sends a user who skipped the sites step to finish setup once a Site exists', () => {
    expect(resolveOnboardingGate({ ...halfway, sitesSkipped: true, hasSites: true, path: '/pro/dashboard' })).toEqual({
      _tag: 'Redirect',
      path: ONBOARDING_ROUTE,
      query: { step: 'sync' },
    })
  })

  it('leaves a finished user alone everywhere else', () => {
    expect(resolveOnboardingGate({ ...onboarded, path: '/pro/dashboard/sites/s_abc/indexing' })).toEqual({ _tag: 'Allow' })
  })
})

describe('resolveOnboardingCompletion', () => {
  const now = new Date('2026-09-15T10:00:00.000Z')

  it('refuses to finish onboarding with no site and no skip', () => {
    expect(resolveOnboardingCompletion({ completedAt: null, hasSites: false, skipSites: false, googleGrant: 'Usable', now })).toEqual({
      _tag: 'Blocked',
      reason: 'no_sites',
      message: 'Connect at least one Site before you finish setup.',
    })
  })

  it('stamps the clock when a site is connected', () => {
    expect(resolveOnboardingCompletion({ completedAt: null, hasSites: true, skipSites: false, googleGrant: 'Usable', now })).toEqual({
      _tag: 'Complete',
      completedAt: '2026-09-15T10:00:00.000Z',
    })
  })

  it('finishes a member of a Team that already has a Site without their own Google grant', () => {
    expect(resolveOnboardingCompletion({ completedAt: null, hasSites: true, skipSites: false, googleGrant: 'Unusable', now })).toMatchObject({ _tag: 'Complete' })
  })

  it('waits for gscdump when it cannot say whether the grant works', () => {
    expect(resolveOnboardingCompletion({ completedAt: null, hasSites: false, skipSites: true, googleGrant: 'Unknown', now })).toEqual({
      _tag: 'Blocked',
      reason: 'google_unverified',
      message: 'Request Indexing could not check your Google connection. Try finishing setup again in a moment.',
    })
  })

  it('refuses the sites skip until Google is connected', () => {
    expect(resolveOnboardingCompletion({ completedAt: null, hasSites: false, skipSites: true, googleGrant: 'Unusable', now })).toEqual({
      _tag: 'Blocked',
      reason: 'google_required',
      message: 'Connect Google Search Console before you finish setup.',
    })
  })

  it('keeps setup open when a connected user skips the sites step', () => {
    expect(resolveOnboardingCompletion({ completedAt: null, hasSites: false, skipSites: true, googleGrant: 'Usable', now })).toEqual({ _tag: 'SitesSkipped' })
  })

  it('counts a site that landed before the skip as connected', () => {
    // The connect request can succeed after the form showed a failure.
    expect(resolveOnboardingCompletion({ completedAt: null, hasSites: true, skipSites: true, googleGrant: 'Usable', now })).toEqual({
      _tag: 'Complete',
      completedAt: '2026-09-15T10:00:00.000Z',
    })
  })

  it('is idempotent for a user who already finished', () => {
    expect(resolveOnboardingCompletion({
      completedAt: new Date('2026-09-01T00:00:00.000Z'),
      hasSites: false,
      skipSites: false,
      googleGrant: 'Unusable',
      now,
    })).toEqual({
      _tag: 'AlreadyComplete',
      completedAt: '2026-09-01T00:00:00.000Z',
    })
  })
})

describe('parseOnboardingCompletedFlag', () => {
  it('treats an absent or non-string flag as finished onboarding', () => {
    expect(parseOnboardingCompletedFlag(undefined)).toBe(true)
    expect(parseOnboardingCompletedFlag(null)).toBe(true)
    expect(parseOnboardingCompletedFlag(['0'])).toBe(true)
  })

  it('reads the opt-out spellings as unfinished onboarding', () => {
    expect(parseOnboardingCompletedFlag('0')).toBe(false)
    expect(parseOnboardingCompletedFlag('false')).toBe(false)
    expect(parseOnboardingCompletedFlag('No')).toBe(false)
  })

  it('keeps every other value on the finished side', () => {
    expect(parseOnboardingCompletedFlag('1')).toBe(true)
    expect(parseOnboardingCompletedFlag('')).toBe(true)
    expect(parseOnboardingCompletedFlag('yes')).toBe(true)
  })
})

describe('hasUsableGoogleGrant', () => {
  it('needs a stored engine key', () => {
    expect(hasUsableGoogleGrant({ gscdumpConnected: false, accountStatus: null })).toBe(false)
    expect(hasUsableGoogleGrant({ gscdumpConnected: true, accountStatus: null })).toBe(true)
  })

  it.each(['scope_missing', 'reauth_required', 'refresh_missing', 'disconnected'] as const)('reads a stored key with gscdump status %s as unusable', (accountStatus) => {
    expect(hasUsableGoogleGrant({ gscdumpConnected: true, accountStatus })).toBe(false)
  })

  it.each(['ready', 'db_provisioning', 'oauth_received'] as const)('reads a stored key with gscdump status %s as usable', (accountStatus) => {
    expect(hasUsableGoogleGrant({ gscdumpConnected: true, accountStatus })).toBe(true)
  })
})
