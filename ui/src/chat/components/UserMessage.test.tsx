// @vitest-environment happy-dom
/**
 * Tests of the "reload" button of `UserMessage`: which messages offer it and what a click does.
 * Rendered with react-dom + `act` (no testing-library in the project).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { UserMessage } from '@/chat/components/UserMessage'
import type { ChatMessage } from '@/chat/lib/chat-message'
import { t } from '@/i18n/i18n-store'

// React expects this flag when `act` is used outside a test renderer.
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const message: ChatMessage = { id: 'm1', role: 'user', content: 'ciao' }
let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  root = createRoot(host)
})
afterEach(() => act(() => root.unmount()))

/** Render the message with the given overrides; returns the resend button (if any) and the spy. */
function render(over: Partial<Parameters<typeof UserMessage>[0]> = {}) {
  const onResend = vi.fn()
  act(() =>
    root.render(
      <UserMessage
        message={message}
        isLast
        streaming={false}
        editing={false}
        renderMarkdownLink={() => null}
        onStartEdit={() => {}}
        onCancelEdit={() => {}}
        onSaveEdit={() => {}}
        onResend={onResend}
        onNavigateBranch={() => {}}
        {...over}
      />,
    ),
  )
  return { button: host.querySelector<HTMLButtonElement>(`button[aria-label="${t('chat.actions.resend')}"]`), onResend }
}

describe('UserMessage resend button', () => {
  /** The last user message can be sent again. */
  it('is offered on the last message and calls onResend', () => {
    const { button, onResend } = render()
    act(() => button!.click())
    expect(onResend).toHaveBeenCalledTimes(1)
  })

  /** Hidden on older or archived messages, while a turn runs and while editing. */
  it.each([
    ['an older message', { isLast: false }],
    ['a running turn', { streaming: true }],
    ['the edit form', { editing: true }],
    ['an archived message', { message: { ...message, archived: true } }],
  ])('is hidden for %s', (_name, over) => {
    expect(render(over).button).toBeNull()
  })
})
