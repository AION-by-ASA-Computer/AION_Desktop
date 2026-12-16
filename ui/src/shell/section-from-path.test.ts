/** Tests of the pure path helpers of the shell: open conversation id and highlighted section. */
import { describe, expect, it } from 'vitest'
import { conversationIdFromPath, sectionFromPath } from './use-conversation-threads'

describe('conversationIdFromPath', () => {
  /** Scenario: only `/c/:id` carries an open conversation. */
  it('extracts the id of a chat route and ignores the rest', () => {
    expect(conversationIdFromPath('/c/abc-123')).toBe('abc-123')
    expect(conversationIdFromPath('/c/abc/extra')).toBe('abc')
    expect(conversationIdFromPath('/models')).toBe('')
    expect(conversationIdFromPath('/')).toBe('')
  })
})

describe('sectionFromPath', () => {
  /** Scenario: each desktop screen highlights its own nav entry; unknown paths count as chat. */
  it('maps paths to sections', () => {
    expect(sectionFromPath('/models')).toBe('models')
    expect(sectionFromPath('/settings/providers')).toBe('settings')
    expect(sectionFromPath('/plugins')).toBe('plugins')
    expect(sectionFromPath('/projects/x')).toBe('projects')
    expect(sectionFromPath('/c/abc')).toBe('chat')
    expect(sectionFromPath('/whatever')).toBe('chat')
  })
})
