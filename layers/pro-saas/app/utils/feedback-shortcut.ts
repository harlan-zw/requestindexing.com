const IGNORED_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT'])

export interface FeedbackShortcutKeyEvent {
  readonly key: string
  readonly ctrlKey: boolean
  readonly metaKey: boolean
  readonly altKey: boolean
  readonly defaultPrevented: boolean
  readonly target: EventTarget | null
}

/**
 * Returns true when a keydown event should open the Send feedback drawer.
 * Typing `?` sets `shiftKey` on most keyboards, so only Ctrl, Meta, and Alt
 * disqualify the shortcut.
 */
export function shouldOpenFeedbackShortcut(event: FeedbackShortcutKeyEvent): boolean {
  if (event.defaultPrevented || event.key !== '?')
    return false
  if (event.ctrlKey || event.metaKey || event.altKey)
    return false
  const target = event.target as { tagName?: string, isContentEditable?: boolean, closest?: (selector: string) => unknown } | null
  if (!target)
    return true
  if (target.tagName && IGNORED_TAGS.has(target.tagName.toUpperCase()))
    return false
  if (target.isContentEditable)
    return false
  if (typeof target.closest === 'function' && target.closest('[contenteditable="true"], [contenteditable=""]'))
    return false
  return true
}
