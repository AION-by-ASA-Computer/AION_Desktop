// @vitest-environment happy-dom
/**
 * Tests of the clickable paths of chat messages: which text the markdown plugin marks, and how the
 * renderers link what the shell says exists (written paths and markdown links), and only that.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UserMarkdown, useMarkdownLink } from './ChatMarkdown'
import { DataContext } from '@/data/data-context'
import type { AppData } from '@/data/index'

let root: Root
let host: HTMLElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** Paths the fake shell knows about. */
const EXISTING = ['/tmp/My Folder/a.txt', '/tmp/b.pdf', '~/notes']

const reveal = vi.fn(async () => {})
const resolve = vi.fn(async (texts: string[]) =>
  texts.map((text) => EXISTING.find((path) => text.startsWith(path)) ?? null),
)
const data = { files: { localPaths: { resolve, reveal } } } as unknown as AppData

function Message({ content }: { content: string }) {
  const link = useMarkdownLink()
  return <UserMarkdown content={content} renderMarkdownLink={link} formatTextWithCitations={(t) => t} />
}

const render = (content: string, value: AppData | null = data) =>
  act(async () =>
    root.render(
      <DataContext.Provider value={value}>
        <Message content={content} />
      </DataContext.Provider>,
    ),
  )

const links = () => Array.from(host.querySelectorAll<HTMLElement>('[role=button][title]'))

describe('local paths in chat messages', () => {
  it('links existing paths in text and inline code, and reveals the clicked one', async () => {
    await render('Saved /tmp/My Folder/a.txt and `/tmp/b.pdf`, see ~/notes.')

    expect(links().map((l) => l.textContent)).toEqual(['/tmp/My Folder/a.txt', '/tmp/b.pdf', '~/notes'])
    expect(host.textContent).toBe('Saved /tmp/My Folder/a.txt and /tmp/b.pdf, see ~/notes.')

    await act(async () => links()[1].click())
    expect(reveal).toHaveBeenCalledWith('/tmp/b.pdf')
  })

  it('reveals the target of a markdown link to a local file', async () => {
    await render('[one](/tmp/b.pdf) [two](<file:///tmp/My Folder/a.txt>)')

    await act(async () => links()[0].click())
    await act(async () => links()[1].click())
    expect(reveal).toHaveBeenCalledWith('/tmp/b.pdf')
    expect(reveal).toHaveBeenCalledWith('/tmp/My Folder/a.txt')
  })

  it('leaves alone code blocks, missing paths, relative paths and web addresses', async () => {
    resolve.mockClear()
    await render('```\n/tmp/b.pdf\n```\n\n/api/users and/or src/a.ts https://example.com/tmp/b.pdf')

    expect(links()).toHaveLength(0)
    expect(resolve.mock.calls.map(([texts]) => texts[0])).toEqual(['/api/users and/or src/a.ts '])
  })

  it('is plain text without a shell', async () => {
    await render('/tmp/b.pdf', null)

    expect(links()).toHaveLength(0)
    expect(host.textContent).toBe('/tmp/b.pdf')
  })
})
