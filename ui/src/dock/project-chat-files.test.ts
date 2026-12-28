/** Tests of `filesOfChat`: which files of a project folder count as made by the chat. */
import { describe, expect, it } from 'vitest'

import type { ChatMessage } from '@/chat/lib/chat-message'
import type { DockArtifactItem } from '@/dock/ArtifactsPanel'
import { filesOfChat } from './project-chat-files'

const files = ['uploads/1/brief.pdf', 'workspace/contract.docx', 'workspace/out/report.docx', 'workspace/make.py', 'workspace/old/make.py'].map((p) => ({ relative_path: p }))
const paths = (messages: ChatMessage[], artifacts: DockArtifactItem[]) => filesOfChat(files, messages, artifacts).map((f) => f.relative_path)

describe('filesOfChat', () => {
  // Scenario: a new chat in a project full of documents has no output, only what was attached to it.
  it('leaves the documents of the project out', () => {
    expect(paths([], [])).toEqual(['uploads/1/brief.pdf'])
  })

  // Scenario: a report made by a script (matched to its turn) and the script the agent wrote; the script with the same
  // name in another folder belongs to the project.
  it('keeps what the chat made', () => {
    const messages: ChatMessage[] = [{ id: 'a', role: 'assistant', content: '', generatedFiles: [{ rp: 'workspace/out/report.docx', label: 'report.docx' }] }]
    const script: DockArtifactItem = { key: 'k', id: 'k', title: 'make.py', language: 'python', typeLabel: 'code', savedPath: 'workspace/make.py', source: 'history', order: 0 }
    expect(paths(messages, [script])).toEqual(['uploads/1/brief.pdf', 'workspace/out/report.docx', 'workspace/make.py'])
  })
})
