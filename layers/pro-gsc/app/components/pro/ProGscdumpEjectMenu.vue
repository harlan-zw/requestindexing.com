<script setup lang="ts">
import type { DropdownMenuItem } from '@nuxt/ui'
import type { GscdumpEjectTarget } from '#layers/pro-gsc/shared/gscdump-eject'
import { useEjectTracker } from '@nuxtseo/design-system/app/components/element/eject-tracker'
import { useClipboard } from '@vueuse/core'
import { computed } from 'vue'
import { UDropdownMenu, UiButton } from '#components'
import { useToast } from '#imports'
import {
  buildGscdumpCliCommand,
  GSCDUMP_MCP_ENDPOINT,
  serializeGscdumpMcpPayload,
} from '#layers/pro-gsc/shared/gscdump-eject'

/**
 * 1-click agent handoff menu for Request Indexing surfaces. Copies a runnable
 * `gscdump` CLI command (`--mode hosted`) or a Hosted MCP (`https://gscdump.com/mcp`)
 * `tools/call` payload, and links to Developers for Agent setup.
 */
const {
  target,
  label = 'CLI / MCP',
  size = 'xs',
  compact = false,
} = defineProps<{
  target: GscdumpEjectTarget | null | undefined
  label?: string
  size?: 'xs' | 'sm'
  /** Render an icon-only button on tight headers. */
  compact?: boolean
}>()

const { copy } = useClipboard({ legacy: true })
const toast = useToast()
const trackEject = useEjectTracker()

const cliCommand = computed(() => target ? buildGscdumpCliCommand(target) : null)
const mcpPayload = computed(() => target ? serializeGscdumpMcpPayload(target) : null)
const available = computed(() => Boolean(cliCommand.value || mcpPayload.value))

async function copyCli() {
  if (!cliCommand.value)
    return
  await copy(cliCommand.value)
  trackEject({ action: 'copy-cli', kind: target?.kind })
  toast.add({
    title: 'gscdump CLI command copied',
    description: 'Runs in Hosted mode (--mode hosted) against your gscdump account.',
    icon: 'check',
    color: 'success',
    duration: 2800,
  })
}

async function copyMcp() {
  if (!mcpPayload.value)
    return
  await copy(mcpPayload.value)
  trackEject({ action: 'copy-mcp', kind: target?.kind })
  toast.add({
    title: 'Hosted MCP payload copied',
    description: `tools/call payload for ${GSCDUMP_MCP_ENDPOINT}.`,
    icon: 'check',
    color: 'success',
    duration: 2800,
  })
}

const items = computed<DropdownMenuItem[][]>(() => {
  const copyGroup: DropdownMenuItem[] = []
  if (cliCommand.value) {
    copyGroup.push({
      label: 'Copy gscdump CLI command',
      description: 'Hosted mode (--mode hosted)',
      icon: 'terminal',
      onSelect: () => { void copyCli() },
    })
  }
  if (mcpPayload.value) {
    copyGroup.push({
      label: 'Copy Hosted MCP payload',
      description: GSCDUMP_MCP_ENDPOINT,
      icon: 'copy',
      onSelect: () => { void copyMcp() },
    })
  }
  const setupGroup: DropdownMenuItem[] = [{
    label: 'Agent setup',
    description: 'Connect Claude, ChatGPT, Gemini, or a coding agent',
    icon: 'plug',
    to: '/pro/dashboard/developers',
  }]
  return copyGroup.length ? [copyGroup, setupGroup] : []
})
</script>

<template>
  <UDropdownMenu
    v-if="available"
    :items="items"
    :modal="false"
    :content="{ align: 'end', sideOffset: 6 }"
    :ui="{ content: 'ui-popover-content w-72' }"
  >
    <UiButton
      purpose="quiet"
      :size="size"
      icon="terminal"
      :label="compact ? undefined : label"
      :aria-label="compact ? 'Copy gscdump CLI command or Hosted MCP payload' : undefined"
      class="min-h-11 shrink-0 sm:min-h-0"
      data-testid="gscdump-eject-menu"
    />
  </UDropdownMenu>
</template>
