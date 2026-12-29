import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import process from 'node:process'
import { readAuthoredWranglerConfig } from '@harlan-zw/nuxt-cloudflare/wrangler'
import { globbySync } from 'globby'
import { externalCheckin } from './shared/checkin-external.ts'
import { CLOUDFLARE_REQUIRED_SECRETS } from './shared/cloudflare.ts'
import { disableDeferredPrefetch, disableEntryDynamicPrefetch } from './shared/deferred-prefetch.ts'
import { markdownVaryRouteRules, redirectRouteRules, runtimeOnlyRouteRules, runtimeOnlySitemapExclude } from './shared/routes.ts'
import { reportPolicy, SENTRY_DSN, sentryDataCollection } from './shared/sentry.ts'

// read all the folders at the server/app path
const recursiveServerAppFolders = globbySync('**/*', {
  cwd: resolve('./layers/core/server/app'),
  onlyDirectories: true,
  deep: 4,
  absolute: true,
})

// The drip email templates, as `#emails/<sequence>/<file>` virtual modules
// holding each Markdown file's text. Ported from nuxtseo.com. A plain `.md`
// import goes through Nitro's raw plugin instead, which marks the chunk
// ROLLUP_NO_REPLACE, so that chunk loses its `globalThis._importMeta_` stub
// and the prerender crashes on `_importMeta_.env`.
function buildEmailVirtuals(emailsDir: string): Record<string, string> {
  if (!existsSync(emailsDir))
    return {}
  const virtual: Record<string, string> = {}
  for (const sequence of readdirSync(emailsDir)) {
    const sequenceDir = resolve(emailsDir, sequence)
    for (const file of readdirSync(sequenceDir).filter(name => name.endsWith('.md')))
      virtual[`#emails/${sequence}/${file.replace(/\.md$/, '')}`] = `export default ${JSON.stringify(readFileSync(resolve(sequenceDir, file), 'utf8'))}`
  }
  return virtual
}

export default defineNuxtConfig({
  // The installed modules still register Nitro 2 hooks.
  nitroLegacy: true,
  features: {
    inlineStyles: true,
  },
  checkin: { external: externalCheckin },
  extends: [
    './apps/marketing',
    './apps/admin',
    './apps/brand-kit',
    './layers/pro-features',
    './layers/pro-saas-auth',
    './layers/pro-saas',
    './layers/pro-gsc',
    './layers/indexing',
    './layers/core',
    // Last, so every site layer above overrides its app.config and config.
    // Its components still win a name clash: they register at priority 10.
    // `@nuxtseo/pro-indexing` extends `@nuxtseo/pro-shell`, which extends
    // `@nuxtseo/design-system`, so one entry brings all three.
    '@nuxtseo/pro-indexing',
    '@nuxtseo/pro-search',
  ],
  nuxtDx: {
    report: true,
    // The published llms route needs its observed, explicit middleware budget.
    sizeBudget: { overridesKb: { 'nuxt-ai-ready': 211 } },
  },

  nuxtSentry: {
    enabled: Boolean(process.env.SENTRY_RELEASE || process.env.GITHUB_SHA),
    dsn: SENTRY_DSN,
    project: 'request-indexing',
    dataCollection: sentryDataCollection,
    policy: reportPolicy,
  },

  drizzleLayers: {
    databases: {
      // One D1, named `pro` to match nuxtseo.com, so its server code imports
      // `#schema/pro` here too.
      pro: { dbFrom: './layers/core/server/utils/drizzle.ts' },
    },
  },

  modules: [
    (_, nuxt) => {
      // Nitro 3 merges wrangler.toml again when it writes the deployment config.
      const authored = readAuthoredWranglerConfig(nuxt.options.rootDir)
      const authoredFlags = authored._tag === 'authored' ? authored.config.compatibility_flags : undefined
      if (!authoredFlags?.length)
        return
      nuxt.hook('nitro:init', (nitro) => {
        const wrangler = nitro.options.cloudflare?.wrangler
        if (wrangler?.compatibility_flags)
          wrangler.compatibility_flags = wrangler.compatibility_flags.filter(flag => !authoredFlags.includes(flag))
      })
    },
    './modules/drizzle-layers',
    '@harlan-zw/nuxt-domain-events',
    '@harlan-zw/nuxt-use-query',
    '@harlan-zw/nuxt-cloudflare',
    '@harlan-zw/nuxt-checkin',
    '@harlan-zw/nuxt-wide-events',
    '@harlan-zw/nuxt-dx',
    'nuxt-auth-utils',
    '@nuxt/image',
    '@nuxt/ui',
    '@vueuse/nuxt',
    '@harlan-zw/comark-content',
    '@nuxtjs/seo',
    '@nuxt/scripts',
    '@nuxt/fonts',
    '@sentry/nuxt/module',
    '@harlan-zw/nuxt-sentry',
  ],

  nuxtCloudflare: {
    kvCache: { binding: 'CACHE' },
    doctor: {
      _tag: 'strict',
      // Full request logs and version-isolated caching are deliberate policies.
      allowedWarnings: ['observability-log-sampling-high', 'workers-cache-assets-billable'],
    },
    requiredSecrets: CLOUDFLARE_REQUIRED_SECRETS,
  },

  wideEvents: {
    service: 'request-indexing',
    request: true,
    fields: [
      'tool.id',
      'tool.outcome',
      'tool.cached',
      'tool.urlCount',
      'tool.resultCount',
      'tool.failureProvenance',
    ],
    exclude: [
      '/__comark_content/**',
      '/_ipx/**',
      '/_nuxt/**',
      '/api/_nuxt_icon/**',
      '/_ws',
    ],
  },

  domainEvents: {
    observer: 'layers/pro-saas/server/utils/domain-event-observer.ts',
    allowEmptyEvents: [
      'pro:gsc:webhook',
      'pro:integration:linked',
      'pro:user:deleted',
    ],
  },

  compatibilityDate: '2026-11-16',

  // `@nuxtseo/design-system` turns auto-imports off so every file in it imports
  // explicitly, the way nuxtseo.com writes them. Nuxt merges layer config into
  // one graph, so that switch would reach the whole app; re-assert it here.
  // The design-system files keep their explicit imports either way.
  imports: { autoImport: true },

  hooks: {
    'build:manifest': (manifest) => {
      disableDeferredPrefetch(manifest, 'layers/pro-gsc/app/internal/gscdump-realtime-runtime.ts')
      disableEntryDynamicPrefetch(manifest)
    },
    // Dev-only server routes never reach a production bundle. Scanned handlers
    // are a separate list from declared ones, so both are filtered. Each
    // handler also 404s unless `import.meta.dev`; this is the second lock, so a
    // missing guard in one file cannot ship an open door.
    'nitro:config': function (config) {
      // Dev-only server routes are never scanned into a production build. Each
      // handler also 404s unless `import.meta.dev`; this is the second lock, so
      // a missing guard in one file cannot ship an open door.
      if (!config.dev) {
        config.ignore = config.ignore || []
        config.ignore.push('api/_dev/**')
      }
      config.typescript = config.typescript || {}
      config.typescript.tsConfig = config.typescript.tsConfig || {}
      config.typescript.tsConfig.include = config.typescript.tsConfig.include || []
      config.typescript.tsConfig.include.push(resolve('./layers/core/server/hooks.d.ts'))
    },
  },

  site: {
    url: 'https://requestindexing.com',
    name: 'Request Indexing',
    description: 'See which pages Google indexed, read the reason for the rest, and send updates with IndexNow.',
    defaultLocale: 'en',
    indexable: true,
  },

  sitemap: {
    zeroRuntime: true,
    // Every runtime-only route is an app page. `shared/routes.ts` owns the list.
    exclude: runtimeOnlySitemapExclude(),
  },

  ogImage: {
    zeroRuntime: true,
  },

  robots: {
    disallow: [
      '/_alt/**',
      '/dashboard/**',
      '/pro/**',
      '/api/**',
      '/auth/**',
      '/kit/**',
    ],
  },

  schemaOrg: {
    identity: {
      type: 'Organization',
      name: 'Request Indexing',
      logo: '/favicon.svg',
    },
  },

  linkChecker: {
    enabled: false,
    runOnBuild: false,
  },

  aiReady: {
    llmsTxt: { directive: { html: true } },
    // Writes the Content-Signal line into robots.txt. An unset `aiTrain`
    // emits `ai-train=no`, so all three are explicit.
    contentSignal: { search: true, aiInput: true, aiTrain: true },
  },

  seo: {
    redirectToCanonicalSiteUrl: false,
    // Unhead deprecates every `twitter:*` meta tag. X reads Open Graph metadata
    // now. This flag stops `nuxt-seo-utils` and `nuxt-og-image` emitting them.
    automaticTwitterTags: false,
  },

  // `@harlan-zw/nuxt-sentry` sets `sourcemap.client` when a Sentry auth token is
  // present, and deliberately leaves the server alone, where Nuxt defaults to true.
  // Without this the server bundle ships its own source maps.
  sourcemap: {
    server: false,
  },

  devtools: { enabled: true },

  skewProtection: {
    // `ws` rides Nitro's Durable Object websocket (cloudflare-module preset +
    // nitro.experimental.websocket, both set below), so the server pushes its
    // deploy version and the client detects a stale build on reconnect.
    updateStrategy: 'ws',
    // `prompt` surfaces the update instead of reloading under the user, which
    // matters on a dashboard where a reload can interrupt work. Rendered by
    // `SkewNotification` in layers/core/app/app.vue; without that component this
    // strategy detects the stale build and then does nothing visible.
    reloadStrategy: 'prompt',
  },

  // Unknown paths answer 404 before Vue renders. A root catch-all page turns
  // this off with warning NUXT_B4019, so guides use `[slug].vue`.
  experimental: { early404: true },

  // `prerender: false` comes from `RUNTIME_ONLY_ROUTE_PREFIXES` so the same list
  // that keeps a route out of the prerender also keeps the site-wide OG image
  // off it. `ogImage.zeroRuntime` cannot render at runtime, so the two must
  // never disagree.
  routeRules: {
    ...runtimeOnlyRouteRules(),
    ...markdownVaryRouteRules(),
    '/_alt/**': { robots: false, prerender: false },
    ...redirectRouteRules(),
    // `/dashboard/**` and `/account/**` are 301'd to the one tree by
    // `layers/pro-saas/server/middleware/00-legacy-dashboard.ts`. A route rule
    // can only swap the prefix, and several of those pages moved further.
  },

  nitro: {
    $development: {
      // The Nitro 3 Miniflare runner crashes while loading this dev bundle.
      devServer: { runner: 'node-worker' },
      plugins: [resolve('./layers/core/server/cloudflare-dev')],
      rolldownConfig: { external: ['wrangler'] },
      kv: {
        'cache': { driver: 'memory' },
        'gscdump-rollout': { driver: 'fs', base: './.data/gscdump-rollout' },
      },
    },
    $prerender: {
      kv: {
        'cache': { driver: 'memory' },
        'gscdump-rollout': { driver: 'fs', base: './.data/gscdump-rollout' },
      },
    },
    virtual: buildEmailVirtuals(resolve('./layers/pro-saas/server/emails')),
    alias: {
      '~/server': resolve('./layers/core/server'),
      // `#schema` aggregates pro-saas's typed drizzle surface. `#schema/pro`
      // and `#db/pro` come from `modules/drizzle-layers` instead.
      '#schema': resolve('./layers/pro-saas/server/database/_surface.ts'),
    },
    prerender: {
      crawlLinks: true,
      routes: ['/'],
      failOnError: true,
    },
    // The declared Durable Object binding handles WebSocket updates.
    preset: 'cloudflare-module',
    cloudflare: {
      deployConfig: true,
      // Pins the worker to nodejs_compat v1. Nothing in the bundle needs v2's
      // fuller `node:stream` since the googleapis/jws chain was removed. To
      // move to v2, put `nodejs_compat_v2` in `wrangler.toml` instead; the
      // module resolves the flag pair Cloudflare accepts.
      nodeCompat: true,
      // Deploy values the authored `wrangler.toml` already carries are not
      // repeated here. @harlan-zw/nuxt-cloudflare reads that file and writes
      // them into the generated config, so a second copy only invites drift.
      wrangler: {
        logpush: true,
        triggers: {
          // Every cron in `scheduledTasks` below must be listed here too, or
          // Cloudflare never fires it.
          crons: ['0 0 * * *', '15 * * * *', '30 * * * *', '*/10 * * * *'],
        },
        vars: {
          NUXT_PUBLIC_BASE_URL: 'https://requestindexing.com',
          // An OAuth client id is public (it ships in every authorize redirect),
          // so it is a default here rather than a build-time requirement. It
          // used to fall back to '', which meant any build run without the env
          // var silently deployed a Worker that could not start a Google
          // sign-in at all.
          NUXT_OAUTH_GOOGLE_CLIENT_ID: process.env.NUXT_OAUTH_GOOGLE_CLIENT_ID
            || '32479086022-b2upoo15sfpo0fpmgdgi95fh6oths219.apps.googleusercontent.com',
          // The Indexing API client of the dedicated Cloud project (gscdump.com
          // ADR-0016). Public like the sign-in client id. Empty until the
          // project exists, and then Submit says access is not set up.
          NUXT_GOOGLE_INDEXING_CLIENT_ID: process.env.NUXT_GOOGLE_INDEXING_CLIENT_ID || '',
          // Kill switch for the daily site-sync fan-out. Set to 'false' while
          // migrating legacy data, so no bulk sync is queued. The Free
          // allowance email ignores this switch and always sends.
          NUXT_NOTIFICATIONS_ENABLED: process.env.NUXT_NOTIFICATIONS_ENABLED || 'false',
          // Switch for the onboarding drip: enrolment and the scheduled
          // sender. A build without the env var deploys it off. The deploy
          // workflow sets it, so production reads its value from there.
          NUXT_ONBOARDING_DRIP_ENABLED: process.env.NUXT_ONBOARDING_DRIP_ENABLED || 'false',
          // Safe rollout gates (`off | shadow | live`) for indexing alerts and
          // monthly digests. Default to `off` until an operator flips them.
          NUXT_NOTIFICATION_ROLLOUT_ALERTS: process.env.NUXT_NOTIFICATION_ROLLOUT_ALERTS || 'off',
          NUXT_NOTIFICATION_ROLLOUT_REPORTS: process.env.NUXT_NOTIFICATION_ROLLOUT_REPORTS || 'off',
          NUXT_NOTIFICATION_ROLLOUT_TYPES: process.env.NUXT_NOTIFICATION_ROLLOUT_TYPES || '',
          NUXT_NOTIFICATION_ROLLOUT_SHADOW_TO: process.env.NUXT_NOTIFICATION_ROLLOUT_SHADOW_TO || '',
          NUXT_NOTIFICATION_ROLLOUT_LIVE_TO: process.env.NUXT_NOTIFICATION_ROLLOUT_LIVE_TO || '',
          NUXT_NOTIFICATION_RECIPIENT_DAILY_CAP: process.env.NUXT_NOTIFICATION_RECIPIENT_DAILY_CAP || '8',
        },
        durable_objects: {
          bindings: [
            { name: '$DurableObject', class_name: '$DurableObject' },
          ],
        },
        migrations: [
          { tag: 'v1', new_classes: ['$DurableObject'] },
        ],
        queues: {
          producers: [
            { queue: 'ri-default', binding: 'QUEUE_DEFAULT' },
            { queue: 'ri-dlq', binding: 'QUEUE_DLQ' },
          ],
          consumers: [
            { queue: 'ri-default', max_batch_size: 1, max_batch_timeout: 10, max_concurrency: 5, max_retries: 3, dead_letter_queue: 'ri-dlq' },
            { queue: 'ri-dlq', max_batch_size: 1, max_batch_timeout: 60, max_concurrency: 1, max_retries: 3 },
          ],
        },
      },
    },
    kv: {
      // Rollout cursors must survive Worker restarts without cache expiration.
      'gscdump-rollout': { driver: 'cloudflare-kv-binding', binding: 'CACHE', base: 'gscdump-rollout' },
    },
    sourcemap: false,
    experimental: {
      asyncContext: true,
      websocket: true,
      tasks: true,
    },
    scheduledTasks: {
      // Daily at midnight UTC.
      '0 0 * * *': ['sync-daily', 'indexing:evaluate-alerts'],
      // Hourly at :15 UTC for due monthly indexing digests.
      '15 * * * *': ['indexing:monthly-digest'],
      // Hourly, off the hour so it never shares a tick with the daily sync.
      // Links sites whose property was verified, or whose grant was repaired
      // in gscdump, after the user last connected Google.
      '30 * * * *': ['reconcile-gscdump-onboarding'],
      // Every 10 minutes, as on nuxtseo.com. Sends the due onboarding drip
      // steps, retries undelivered feedback alerts, dispatches indexing alert
      // outbox rows, and advances pending coordinated host switches.
      '*/10 * * * *': ['email:process-drips', 'email:feedback-operator-alerts', 'indexing:dispatch-alert-outbox', 'reconcile-site-host-switches'],
    },
    imports: {
      // See the root `imports` block: the design-system layer turns auto-imports
      // off for the whole graph, so the server side re-asserts it too.
      autoImport: true,
      dirs: recursiveServerAppFolders,
    },
  },

  icon: {
    serverBundle: 'remote',
    clientBundle: {
      scan: true,
    },
  },

  app: {
    pageTransition: {
      name: 'page',
      mode: 'out-in',
    },
    head: {
      templateParams: {
        separator: '·',
      },
      script: [
        {
          'src': 'https://cdn.usefathom.com/script.js',
          'data-spa': 'auto',
          'data-site': 'UHBNWPCP',
          'defer': true,
        },
      ],
      meta: [
        // The only theme-color metas. A keyed `useHead` theme-color has no
        // server tag the client can match, so hydration appends a duplicate.
        { name: 'theme-color', content: '#1c1f0e', media: '(prefers-color-scheme: dark)' },
        { name: 'theme-color', content: '#f7f7eb', media: '(prefers-color-scheme: light)' },
        // `seo.automaticTwitterTags: false` drops every inferred `twitter:*`
        // tag. X still reads the card type from this one.
        { name: 'twitter:card', content: 'summary_large_image' },
      ],
    },
  },

  vite: {
    build: {
      // Callback profiling is opt-in. Its ratio is not an application defect.
      rolldownOptions: { checks: { bundlerTimings: false } },
    },
    optimizeDeps: {
      // Prebundle lazy route dependencies before the first browser request.
      include: [
        '@gscdump/sdk/lifecycle',
        '@gscdump/sdk/v1',
        '@unhead/schema-org/vue',
        'date-fns',
        'gscdump',
        'gscdump/client',
        'motion-v',
        'reka-ui',
      ],
      // `@nuxt/ui` pins `@tanstack/vue-table@8`, this repo depends on v9 for the
      // design-system table. Vite's pre-bundler flattens both onto the hoisted
      // `@tanstack/table-core@9`, and v8's `createTable` import then resolves to
      // nothing, so every page rendering a `UTable` 500s in dev. Serving them
      // from source keeps each package on its own `table-core`.
      exclude: [
        '@tanstack/vue-table',
        '@tanstack/table-core',
      ],
    },
  },

  runtimeConfig: {
    adminApiKey: '', // .env NUXT_ADMIN_API_KEY
    appSecret: '',
    checkinToken: '',
    // Sandbox subscription reconciliation only. Payments remain disabled.
    stripeReconciliationEnabled: false,
    // Gates live Stripe billing (Checkout, Customer Portal, Billing status, and
    // live webhook binding). Off by default until Stripe price IDs are set.
    stripeBillingEnabled: false,
    stripeSecretKey: '',
    stripeWebhookSecret: '',
    stripePriceIdMonthly: '',
    stripePriceIdAnnual: '',
    // Gates the daily sync fan-out. The Free allowance email always sends.
    // Override with NUXT_NOTIFICATIONS_ENABLED.
    notificationsEnabled: true,
    // Gates the onboarding drip: enrolment and the scheduled sender. Off
    // unless NUXT_ONBOARDING_DRIP_ENABLED turns it on.
    onboardingDripEnabled: false,
    // Notification delivery rollout gates (`off | shadow | live`). Default safely
    // to `off` until an operator flips them via environment variables.
    notificationRollout: {
      alerts: 'off',
      reports: 'off',
      lifecycle: 'off',
    },
    notificationRolloutTypes: '',
    notificationRolloutShadowTo: '',
    notificationRolloutLiveTo: '',
    notificationRecipientDailyCap: 8,
    key: '', // .env NUXT_KEY
    serviceSigningSecret: '',
    session: {
      maxAge: 60 * 60 * 24 * 90, // 3mo
    },
    gscdump: {
      apiUrl: 'https://gscdump.com/api',
      apiKey: '',
      webhookSecret: '',
      // Where gscdump delivers webhooks for sites we register. Override via
      // NUXT_GSCDUMP_WEBHOOK_URL in dev/preview (e.g. a tunnel); the default
      // silently points non-prod registrations at prod otherwise.
      webhookUrl: 'https://requestindexing.com/api/webhooks/gscdump',
    },
    dataforseo: {
      login: '',
      password: '',
      // Daily ceiling (USD) for ALL DataForSEO tool spend combined, counted
      // from the provider's measured per-response cost in the `cache` KV.
      // Once spent, the public tools answer 429 for the rest of the UTC day.
      // NUXT_DATAFORSEO_DAILY_BUDGET_USD.
      dailyBudgetUsd: '5',
    },
    public: {
      baseUrl: 'https://requestindexing.com',
      // Nav rows a flag can switch off. `bing` covers both Bing surfaces and
      // the Integrations card. gscdump 4.8.0 ships the partner operations they
      // read, so it is on; set NUXT_PUBLIC_FEATURES_BING=false to hide them.
      // See layers/pro-features/shared/manifest.ts.
      features: {
        bing: true,
        billing: false,
      },
    },
    // One OAuth client in a Cloud project that serves only the Indexing API
    // scope. gscdump refreshes the grant with the same client and sends every
    // Submission through it (gscdump.com ADR-0016).
    googleIndexing: {
      clientId: '',
      clientSecret: '',
    },
  },
})
