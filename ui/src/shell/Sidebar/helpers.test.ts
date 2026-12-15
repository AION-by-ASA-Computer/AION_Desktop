/** Tests of the sidebar helpers: favorite flag and folder error mapping. */
import { describe, expect, it } from 'vitest'
import { FolderError } from '@/data/folders'
import type { ConversationSummary } from '@/domain/entities'
import { folderErrorMessage, isFavorite } from './helpers'

const conv = (metadata?: Record<string, unknown>): ConversationSummary => ({ id: 'c', profile_slug: 'p', metadata })

describe('isFavorite', () => {
  /** Scenario: the flag may come back as boolean or as the string "true" from older stores. */
  it('accepts true and "true" only', () => {
    expect(isFavorite(conv({ favorite: true }))).toBe(true)
    expect(isFavorite(conv({ favorite: 'true' }))).toBe(true)
    expect(isFavorite(conv({ favorite: false }))).toBe(false)
    expect(isFavorite(conv())).toBe(false)
  })
})

describe('folderErrorMessage', () => {
  const t = (key: string) => key
  /** Scenario: each folder error code maps to its own message, anything else to the generic one. */
  it('maps FolderError codes and falls back to the generic message', () => {
    expect(folderErrorMessage(new FolderError('folder_name_taken'), t)).toBe('sidebar.folders.name_taken')
    expect(folderErrorMessage(new FolderError('folder_name_too_long'), t)).toBe('sidebar.folders.name_too_long')
    expect(folderErrorMessage(new FolderError('folder_limit_reached'), t)).toBe('sidebar.folders.limit_reached')
    expect(folderErrorMessage(new FolderError('folder_not_found'), t)).toBe('sidebar.folders.error')
    expect(folderErrorMessage(new Error('boom'), t)).toBe('sidebar.folders.error')
  })
})
