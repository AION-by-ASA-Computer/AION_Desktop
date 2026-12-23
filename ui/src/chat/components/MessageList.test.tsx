// @vitest-environment happy-dom
/**
 * Tests of the transcript while a turn streams: what is already finished is not rendered again, and
 * the memoised messages still act on, and show, the current state of the view.
 * Markdown is replaced by a component that records what it is asked to parse, the costly part.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setSessionDownloadUrlResolver } from '@/chat/api-shim'
import type { ChatMessage } from '@/chat/lib/chat-message'
import { useFeed } from '@/chat/lib/use-feed'
import type { TurnRecord } from '@/chat/turn-store'
import type { SessionFileRow } from '@/domain/entities'
import { newTurn } from '@/domain/sse/reducer'
import type { TurnSegment } from '@/domain/sse/types'
import { MessageList } from './MessageList'

const parsed = vi.hoisted(() => [] as string[])
vi.mock('react-markdown', () => ({
  default: ({ children }: { children: string }) => {
    parsed.push(children)
    return <p>{children}</p>
  },
}))

const stored: ChatMessage[] = [
  { id: 'u0', role: 'user', content: 'old question' },
  {
    id: 'a0',
    role: 'assistant',
    content: 'old answer',
    segments: [
      { kind: 'text', id: 't0', content: 'old answer' },
      { kind: 'artifact', id: 'f0', title: 'report.docx', artType: 'file', buffer: '', savedPath: 'workspace/report.docx' },
    ],
  },
]
/** Steps the running turn already made: a note, then the tool call it announces. */
const pastSteps: TurnSegment[] = [
  { kind: 'text', id: 'n1', content: 'past note' },
  { kind: 'tool', id: 'k1', name: 'browser_click', input: {}, status: 'done' },
]
const attachments: TurnRecord['attachments'] = []
/** The running turn after streaming `answer`. */
const streamed = (answer: string): TurnRecord => ({
  conversationId: 'c',
  status: 'running',
  userMessageId: 'u1',
  assistantMessageId: 'a1',
  prompt: 'new question',
  attachments,
  state: { ...newTurn(), segments: [...pastSteps, { kind: 'text', id: 'x', content: answer }] },
  thinkingRequested: false,
  startedAt: 1,
  epoch: 1,
})

type ViewProps = { turn?: TurnRecord; files?: SessionFileRow[]; onRegenerate?: () => void }
const noFiles: SessionFileRow[] = []

/** Same wiring as `ChatView`: the feed is memoised, the handlers are new at every render. */
function View({ turn, files = noFiles, onRegenerate = () => {} }: ViewProps) {
  const feed = useFeed(stored, turn)
  return (
    <MessageList
      conversationId="c"
      messages={feed.messages}
      sessionFiles={files}
      turn={feed.live}
      streaming={turn?.status === 'running'}
      toolsView="compact"
      editingMessageId={null}
      scrollKey={0}
      onStartEdit={() => {}}
      onCancelEdit={() => {}}
      onSaveEdit={() => {}}
      onNavigateBranch={() => {}}
      onRate={() => {}}
      onRegenerate={() => onRegenerate()}
      threadCount={() => 0}
      onOpenThreads={() => {}}
      onContainer={() => {}}
      onOpenFile={() => {}}
    />
  )
}

let root: Root
let host: HTMLElement
const render = (props: ViewProps) => act(async () => root.render(<View {...props} />))

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  parsed.length = 0
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  setSessionDownloadUrlResolver(null)
})

describe('MessageList', () => {
  /** Scenario: the answer grows → only the growing text is parsed, not old messages nor past notes. */
  it('parses only the text that is streaming', async () => {
    await render({ turn: streamed('new') })
    expect(parsed).toEqual(expect.arrayContaining(['old question', 'old answer', 'new question', 'past note', 'new']))
    parsed.length = 0
    await render({ turn: streamed('new answer') })
    expect(parsed).toEqual(['new answer'])
    expect(host.textContent).toContain('new answer')
  })

  /** Scenario: "regenerate" on a message rendered long ago runs the handler of the latest render. */
  it('calls the current handler from a memoised message', async () => {
    const stale = vi.fn()
    const current = vi.fn()
    await render({ onRegenerate: stale })
    await render({ onRegenerate: current })
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[data-message-id="a0"] button')]
    for (const b of buttons) await act(async () => b.click())
    expect(current).toHaveBeenCalled()
    expect(stale).not.toHaveBeenCalled()
  })

  /** Scenario: the files are listed after the messages are on screen → their cards get the link. */
  it('refreshes the file cards of old messages when the files are listed', async () => {
    await render({})
    const before = host.querySelector('[data-message-id="a0"]')!.innerHTML
    setSessionDownloadUrlResolver((_, path) => `asset://${path}`)
    await render({ files: [{ relative_path: 'workspace/report.docx' }] })
    expect(host.querySelector('[data-message-id="a0"]')!.innerHTML).not.toBe(before)
  })
})
