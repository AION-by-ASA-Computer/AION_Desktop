/**
 * Tests of the in-memory `projects` port (browser preview and UI tests); the same rules are tested in
 * Rust (`src-tauri/src/projects/`).
 */
import { describe, expect, it } from 'vitest'
import { createMemoryStore } from './memory'
import { createMemoryProjects } from './projects'

/** A projects port over a fresh in-memory conversations store. */
function setup() {
  const store = createMemoryStore()
  return createMemoryProjects({ conversations: store.conversations })
}

describe('createMemoryProjects', () => {
  /** Scenario: names are normalised, slugs stay unique, the default folder follows the name. */
  it('creates projects with unique slugs under the default folder', async () => {
    const port = setup()
    const a = await port.create({ name: '  Piano   Q3 ', description: ' note ' })
    const b = await port.create({ name: 'Piano Q3' })
    expect(a).toMatchObject({ slug: 'piano-q3', name: 'Piano Q3', description: 'note', root_path: '~/Documents/AION/Piano Q3' })
    expect(b.slug).toBe('piano-q3-2')
    expect((await port.list()).map((p) => p.slug).sort()).toEqual(['piano-q3', 'piano-q3-2'])
  })

  /** Scenario: an empty name and a too-long instruction text are refused with their codes. */
  it('rejects an empty name and instructions over the limit', async () => {
    const port = setup()
    await expect(port.create({ name: '   ' })).rejects.toMatchObject({ code: 'project_name_required' })
    const { slug } = await port.create({ name: 'P' })
    const { max_chars } = await port.getInstructions(slug)
    await expect(port.saveInstructions(slug, 'x'.repeat(max_chars + 1))).rejects.toMatchObject({
      code: 'project_soul_too_long',
    })
    await port.saveInstructions(slug, '  Rispondi in italiano.  ')
    expect(await port.get(slug)).toMatchObject({ has_soul: true, soul_excerpt: 'Rispondi in italiano.' })
  })

  /** Scenario: an upload never overwrites a file, and the scan reports how each kind is read. */
  it('keeps both files on a name clash and reports the file statuses', async () => {
    const port = setup()
    const { slug } = await port.create({ name: 'Docs' })
    const bytes = new Uint8Array([1, 2, 3])
    expect(await port.upload(slug, 'note.md', bytes)).toBe('note.md')
    expect(await port.upload(slug, 'note.md', bytes)).toBe('note (2).md')
    await port.upload(slug, 'report.pdf', bytes)
    await port.upload(slug, 'budget.xlsx', bytes)
    const { files } = await port.scan(slug)
    expect(Object.fromEntries(files.map((f) => [f.path, f.status]))).toEqual({
      'budget.xlsx': 'unsupported',
      'note (2).md': 'direct',
      'note.md': 'direct',
      'report.pdf': 'pending',
    })
  })

  /** Scenario: a chat belongs to one project only; creating it again in the same one is idempotent. */
  it('joins a chat to one project only', async () => {
    const port = setup()
    const a = await port.create({ name: 'A', color: 'plum' })
    const b = await port.create({ name: 'B' })
    const row = await port.createConversation(a.slug, 'chat-1')
    expect(row).toMatchObject({ id: 'chat-1', project_slug: a.slug, project_name: 'A', project_color: 'plum' })
    await expect(port.createConversation(a.slug, 'chat-1')).resolves.toMatchObject({ project_slug: a.slug })
    await expect(port.createConversation(b.slug, 'chat-1')).rejects.toMatchObject({ code: 'conversation_not_in_project' })
  })

  /** Scenario: a deleted project is gone; its slug then answers `project_not_found`. */
  it('deletes a project', async () => {
    const port = setup()
    const { slug } = await port.create({ name: 'Temp' })
    await port.delete(slug)
    await expect(port.get(slug)).rejects.toMatchObject({ code: 'project_not_found' })
    expect(await port.list()).toEqual([])
  })
})
