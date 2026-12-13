<script setup lang="ts">
import type { CompareMode, DateRangeResult } from '@gscdump/sdk/period'
import type { Period } from '../../composables/useGscPeriod'
import { GSC_STABLE_LATENCY_DAYS } from '@gscdump/sdk/gsc-constants'
import { COMPARE_OPTIONS, PERIOD_PRESETS } from '@gscdump/sdk/period-presets'
import { periodVizColors } from '@nuxtseo/design-system/app/composables/dataVizColors'
import { parseReportingDay } from '@nuxtseo/design-system/app/composables/formatting'
import { useIntervalFn } from '@vueuse/core'
import { RadioGroupItem, RadioGroupRoot } from 'reka-ui'
import { computed, onUnmounted, ref, watch } from 'vue'
import { ClientOnly, UFormField, UiButton, UiIcon, UiInput, UiMetricLabel, UiPopover, UiTooltip, USwitch } from '#components'
import { compareRange, parseCustomPeriod, periodToDateRange } from '../../composables/useGscPeriod'

const { showCompare = true, showStable = true, dateRange: dateRangeOverride, dateBounds } = defineProps<{
  showCompare?: boolean
  showStable?: boolean
  /** Override the displayed range when a surface anchors dates to provider data (for example Bing). */
  dateRange?: DateRangeResult
  dateBounds?: { start: string, end: string }
}>()

const period = defineModel<Period>('period', { required: true })
const compareMode = defineModel<CompareMode>('compareMode', { required: true })
const stableData = defineModel<boolean>('stableData', { required: true })

const open = ref(false)

// Countdown to next GSC data update (midnight PST)
const countdown = ref('')

function updateCountdown() {
  const now = new Date()
  const pstNow = new Date(now.toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }))
  const msUntilMidnight = (24 * 60 * 60 * 1000)
    - (pstNow.getHours() * 3600000 + pstNow.getMinutes() * 60000 + pstNow.getSeconds() * 1000)
  const totalSeconds = Math.floor(msUntilMidnight / 1000)
  const h = Math.floor(totalSeconds / 3600)
  const m = Math.floor((totalSeconds % 3600) / 60)
  countdown.value = `${h}h ${m}m`
}

if (import.meta.client) {
  updateCountdown()
  const { pause } = useIntervalFn(updateCountdown, 60_000)
  onUnmounted(pause)
}

const rollingPresets = PERIOD_PRESETS.filter(p => p.group === 'rolling')
const calendarPresets = PERIOD_PRESETS.filter(p => p.group === 'calendar')

const dateRange = computed(() => dateRangeOverride ?? periodToDateRange(period.value, stableData.value))
const cmpRange = computed(() => compareRange(dateRange.value, compareMode.value))
const draftStart = ref('')
const draftEnd = ref('')
watch(open, (show) => {
  if (show && dateBounds) {
    draftStart.value = dateRange.value.start
    draftEnd.value = dateRange.value.end
  }
})

function selectCustomPeriod() {
  const start = draftStart.value
  const end = draftEnd.value
  if (dateBounds && start && end && dateBounds.start <= start && start <= end && end <= dateBounds.end)
    selectPeriod(`custom:${start}:${end}`)
}

// Reporting-day labels — UTC frame so they don't drift per viewer (ADR-0082).
const rangeFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
const rangeFmtYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const numFmt = new Intl.NumberFormat('en-US')

function getPeriodLabel(period: Period): string {
  const custom = parseCustomPeriod(period)
  if (custom) {
    const s = parseReportingDay(custom.start)
    const e = parseReportingDay(custom.end)
    return s.getUTCFullYear() === e.getUTCFullYear()
      ? `${rangeFmt.format(s)} – ${rangeFmtYear.format(e)}`
      : `${rangeFmtYear.format(s)} – ${rangeFmtYear.format(e)}`
  }
  return PERIOD_PRESETS.find(p => p.value === period)?.label ?? period
}

function formatRange(start: string, end: string) {
  const s = parseReportingDay(start)
  const e = parseReportingDay(end)
  if (s.getUTCFullYear() !== e.getUTCFullYear())
    return `${rangeFmtYear.format(s)} – ${rangeFmtYear.format(e)}`
  return `${rangeFmt.format(s)} – ${rangeFmtYear.format(e)}`
}

const SHORT_CALENDAR_LABELS: Record<string, string> = {
  'this-week': 'WTD',
  'this-month': 'MTD',
  'last-month': 'Last mo',
  'this-quarter': 'QTD',
  'this-year': 'YTD',
}

function getPeriodShortLabel(period: Period): string {
  if (parseCustomPeriod(period))
    return `${dateRange.value.days}d`
  return SHORT_CALENDAR_LABELS[period] ?? period
}

const triggerLabel = computed(() => {
  const full = getPeriodLabel(period.value)
  const short = getPeriodShortLabel(period.value)
  const comparison = showCompare && compareMode.value !== 'none'
    ? ` vs ${compareMode.value === 'year' ? 'YoY' : 'prev'}`
    : ''
  return `Date range: ${full}${comparison}${short === full ? '' : `, ${short}`}`
})

function selectPeriod(p: Period) {
  period.value = p
  open.value = false
}
</script>

<template>
  <UiPopover v-model:open="open" :content="{ align: 'start', side: 'bottom', sideOffset: 8 }">
    <!-- Trigger -->
    <button
      type="button"
      :aria-label="triggerLabel"
      :aria-expanded="open"
      class="min-h-11 sm:min-h-0 sm:h-8 cursor-pointer inline-flex items-center gap-2 px-2.5 rounded-lg text-xs font-medium transition-colors duration-150 border outline-none focus-visible:ring-2 focus-visible:ring-primary"
      :class="[
        open
          ? 'border-accented bg-elevated text-highlighted'
          : 'border-default bg-default text-default hover:border-accented hover:bg-muted/60',
      ]"
    >
      <UiIcon name="calendar" class="size-3.5 shrink-0 text-dimmed" aria-hidden="true" />
      <span data-toolbar-label class="whitespace-nowrap">{{ getPeriodLabel(period) }}</span>
      <span data-toolbar-short class="hidden whitespace-nowrap">{{ getPeriodShortLabel(period) }}</span>
      <span
        v-if="showCompare && compareMode !== 'none'"
        data-toolbar-label
        class="inline-flex items-center gap-1.5 border-l border-default/80 pl-2 text-mini font-normal text-muted whitespace-nowrap"
      >
        <span
          class="size-1.5 rounded-full shrink-0"
          :style="{ backgroundColor: compareMode === 'year' ? periodVizColors.current.color : periodVizColors.comparison.color }"
          aria-hidden="true"
        />
        vs {{ compareMode === 'year' ? 'YoY' : 'prev' }}
      </span>
      <UiIcon name="expand" data-toolbar-chevron class="size-3 shrink-0 text-dimmed -mr-0.5" aria-hidden="true" />
    </button>

    <!-- Popover content -->
    <template #panel>
      <div class="w-[min(440px,calc(100vw-2rem))]">
        <div class="flex flex-col sm:flex-row divide-y sm:divide-y-0 sm:divide-x divide-default">
          <!-- Left panel: Presets -->
          <div class="sm:w-[190px] py-1.5" role="group" :aria-label="`Period presets, current: ${getPeriodLabel(period)}`">
            <div class="px-3 pt-1 pb-2">
              <UiMetricLabel aria-hidden="true">
                Rolling
              </UiMetricLabel>
            </div>
            <div>
              <button
                v-for="preset in rollingPresets"
                :key="preset.value"
                type="button"
                :aria-pressed="period === preset.value"
                class="group relative flex min-h-11 w-full cursor-pointer items-center gap-2 py-[5px] pl-3 pr-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset sm:min-h-0"
                :class="[
                  period === preset.value
                    ? 'text-default bg-elevated'
                    : 'text-muted hover:text-default hover:bg-[var(--ui-bg-elevated)]/50',
                ]"
                @click="selectPeriod(preset.value)"
              >
                <!-- Active indicator bar -->
                <span
                  v-if="period === preset.value"
                  class="absolute left-0 inset-y-0.5 w-[2px] rounded-full bg-primary"
                />
                <span class="flex-1 text-left">{{ preset.label }}</span>
                <UiIcon
                  v-if="period === preset.value"
                  name="check"
                  class="size-3 text-primary"
                  aria-hidden="true"
                />
              </button>
            </div>

            <div class="mx-3 my-1.5 border-t border-default/50" role="separator" />

            <div class="px-3 pb-2">
              <UiMetricLabel aria-hidden="true">
                Calendar
              </UiMetricLabel>
            </div>
            <div>
              <button
                v-for="preset in calendarPresets"
                :key="preset.value"
                type="button"
                :aria-pressed="period === preset.value"
                class="group relative flex min-h-11 w-full cursor-pointer items-center gap-2 py-[5px] pl-3 pr-3 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset sm:min-h-0"
                :class="[
                  period === preset.value
                    ? 'text-default bg-elevated'
                    : 'text-muted hover:text-default hover:bg-[var(--ui-bg-elevated)]/50',
                ]"
                @click="selectPeriod(preset.value)"
              >
                <span
                  v-if="period === preset.value"
                  class="absolute left-0 inset-y-0.5 w-[2px] rounded-full bg-primary"
                />
                <span class="flex-1 text-left">{{ preset.label }}</span>
                <UiIcon
                  v-if="period === preset.value"
                  name="check"
                  class="size-3 text-primary"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          <!-- Right panel: Context + Comparison -->
          <div class="flex-1 flex flex-col">
            <!-- Date readout -->
            <div class="px-3.5 pt-3 pb-2.5">
              <div class="flex items-baseline gap-2">
                <UiMetricLabel>Range</UiMetricLabel>
                <span class="text-mini text-dimmed">{{ numFmt.format(dateRange.days) }}d</span>
              </div>
              <p class="text-xs font-semibold mt-1 tracking-tight">
                {{ formatRange(dateRange.start, dateRange.end) }}
              </p>
              <!-- Comparison range inline -->
              <p
                v-if="showCompare && cmpRange"
                class="text-mini mt-1 flex items-center gap-1.5"
                :class="compareMode === 'year' ? `${periodVizColors.current.text} opacity-70` : `${periodVizColors.comparison.text} opacity-70`"
              >
                <span class="size-1 rounded-full" :class="compareMode === 'year' ? periodVizColors.current.dot : periodVizColors.comparison.dot" />
                {{ formatRange(cmpRange.start, cmpRange.end) }}
              </p>
            </div>

            <form v-if="dateBounds" class="flex flex-col gap-2 border-t border-default/50 px-3.5 py-2.5" @submit.prevent="selectCustomPeriod">
              <UFormField label="Start date" name="startDate">
                <UiInput v-model="draftStart" type="date" size="sm" class="min-h-11 w-full sm:min-h-0" :min="dateBounds.start" :max="dateBounds.end" required />
              </UFormField>
              <UFormField label="End date" name="endDate">
                <UiInput v-model="draftEnd" type="date" size="sm" class="min-h-11 w-full sm:min-h-0" :min="draftStart || dateBounds.start" :max="dateBounds.end" required />
              </UFormField>
              <UiButton type="submit" label="Apply" purpose="cta" size="xs" class="min-h-11 self-start sm:min-h-0" />
            </form>

            <div v-if="showCompare" class="border-t border-default/50" role="separator" />

            <!-- Comparison mode -->
            <div v-if="showCompare" class="px-3.5 py-2.5">
              <UiMetricLabel>Compare To</UiMetricLabel>
              <RadioGroupRoot :model-value="compareMode" aria-label="Comparison mode" class="mt-1.5 flex flex-col gap-0.5" @update:model-value="compareMode = COMPARE_OPTIONS.find(option => option.value === $event)?.value ?? compareMode">
                <RadioGroupItem
                  v-for="opt in COMPARE_OPTIONS"
                  :key="opt.value"
                  :value="opt.value"
                  class="flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset sm:min-h-0"
                  :class="[
                    compareMode === opt.value
                      ? 'text-default bg-elevated'
                      : 'text-muted hover:text-default hover:bg-[var(--ui-bg-elevated)]/50',
                  ]"
                >
                  <span
                    class="size-3 rounded-full border-2 shrink-0 transition-colors"
                    :class="compareMode === opt.value ? 'border-primary bg-primary' : 'border-accented'"
                    aria-hidden="true"
                  />
                  <span class="flex-1 text-left">{{ opt.label }}</span>
                </RadioGroupItem>
              </RadioGroupRoot>
            </div>

            <div v-if="showStable" class="border-t border-default/50" role="separator" />

            <!-- Stable data + next update -->
            <div v-if="showStable" class="px-3.5 py-2.5">
              <div class="flex items-center justify-between">
                <div class="flex items-center gap-1.5">
                  <UiMetricLabel>Stable Data</UiMetricLabel>
                  <UiTooltip
                    :title="stableData ? 'Stable Data (On)' : 'Stable Data (Off)'"
                    :description="stableData
                      ? `End date offset by ${GSC_STABLE_LATENCY_DAYS} days. Google takes ~3 days to finalize metrics, this ensures completeness.`
                      : 'Data extends to yesterday. Recent days may show incomplete metrics as Google is still processing.'"
                    side="right"
                    size="md"
                    icon-size="xs"
                  />
                </div>
                <USwitch v-model="stableData" size="xs" aria-label="Use stable (finalized) data" />
              </div>
              <ClientOnly>
                <p class="flex items-center gap-1 text-mini text-dimmed mt-1.5">
                  <UiIcon name="clock" class="size-3" aria-hidden="true" />
                  <span>Next update in {{ countdown }}</span>
                  <UiTooltip
                    title="Next data update"
                    description="Time until next midnight PST, when Google Search Console publishes new data."
                    side="right"
                    size="md"
                    icon-size="xs"
                  />
                </p>
              </ClientOnly>
            </div>
          </div>
        </div>
      </div>
    </template>
  </UiPopover>
</template>
