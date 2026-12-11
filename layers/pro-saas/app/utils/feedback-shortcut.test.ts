import { describe, expect, it } from 'vitest'
import { shouldOpenFeedbackShortcut } from './feedback-shortcut'

function keyEvent(overrides: Partial<Parameters<typeof shouldOpenFeedbackShortcut>[0]> = {}) {
  return {
    key: '?',
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: { tagName: 'DIV', isContentEditable: false } as unknown as EventTarget,
    ...overrides,
  }
}

describe('shouldOpenFeedbackShortcut', () => {
  it('opens on plain ? keydown outside editable controls', () => {
    expect(shouldOpenFeedbackShortcut(keyEvent())).toBe(true)
    expect(shouldOpenFeedbackShortcut(keyEvent({ target: null }))).toBe(true)
  })

  it.each(['INPUT', 'TEXTAREA', 'SELECT', 'input', 'textarea'])('ignores ? when focused on %s', (tagName) => {
    expect(shouldOpenFeedbackShortcut(keyEvent({
      target: { tagName, isContentEditable: false } as unknown as EventTarget,
    }))).toBe(false)
  })

  it('ignores ? inside contenteditable elements and descendants', () => {
    expect(shouldOpenFeedbackShortcut(keyEvent({
      target: { tagName: 'DIV', isContentEditable: true } as unknown as EventTarget,
    }))).toBe(false)
    expect(shouldOpenFeedbackShortcut(keyEvent({
      target: { tagName: 'SPAN', isContentEditable: false, closest: () => ({}) } as unknown as EventTarget,
    }))).toBe(false)
  })

  it.each([
    { label: 'ctrlKey', overrides: { ctrlKey: true } },
    { label: 'metaKey', overrides: { metaKey: true } },
    { label: 'altKey', overrides: { altKey: true } },
    { label: 'defaultPrevented', overrides: { defaultPrevented: true } },
    { label: 'other key', overrides: { key: '/' } },
  ])('ignores shortcut when $label is set', ({ overrides }) => {
    expect(shouldOpenFeedbackShortcut(keyEvent(overrides))).toBe(false)
  })
})
