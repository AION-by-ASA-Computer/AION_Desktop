/**
 * Markdown renderer of the dock file preview, with a "rendered / source" toggle.
 *
 * Role: renders `.md` files of the chat with the same pipeline as the chat bubbles
 * (`UserMarkdown`: GFM tables, KaTeX math, shiki code, mermaid), so a report the agent wrote looks
 * in the dock exactly as it would in the conversation. Citation markers mean nothing outside a
 * message, so the citation formatter is the identity.
 * The toggle is portaled into the floating view bar, to leave the whole height to the document.
 * Used by: `dock/FilePreview.tsx`.
 */
import { useCallback, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Code2 } from 'lucide-react'

import { UserMarkdown, useMarkdownLink } from '@/chat/components/ChatMarkdown'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { PREVIEW_ICON_BUTTON } from './preview-ui'
import { TextPreview } from './TextPreview'
import { useDomSearch } from './useDomSearch'
import type { PreviewControls } from './usePreviewControls'

/** Markdown files carry no chat citations: leave the text untouched. */
const noCitations = (text: string) => text

type Props = {
  /** The decoded markdown source. */
  text: string
  controls: PreviewControls
}

export function MarkdownPreview({ text, controls }: Props) {
  const t = useT()
  const [source, setSource] = useState(false)
  const label = t(source ? 'dock.file.view_rendered' : 'dock.file.view_source')

  return (
    <>
      {controls.headerSlot
        ? createPortal(
            <button
              type="button"
              className={cn(PREVIEW_ICON_BUTTON, source && 'bg-primary/10 text-primary')}
              aria-pressed={source}
              aria-label={label}
              title={label}
              onClick={() => setSource((v) => !v)}
            >
              <Code2 size={16} />
            </button>,
            controls.headerSlot,
          )
        : null}
      {source ? <TextPreview text={text} controls={controls} /> : <RenderedMarkdown text={text} controls={controls} />}
    </>
  )
}

/** The rendered view; a component of its own so each view runs its own text search. */
function RenderedMarkdown({ text, controls }: Props) {
  const renderLink = useMarkdownLink()
  const scrollRef = useRef<HTMLDivElement>(null)
  const wrapperRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const getArea = useCallback(
    () =>
      contentRef.current && scrollRef.current && wrapperRef.current
        ? { content: contentRef.current, scroller: scrollRef.current, wrapper: wrapperRef.current }
        : null,
    [],
  )
  useDomSearch(controls, getArea)

  return (
    <div ref={scrollRef} className="min-h-0 flex-1 overflow-auto p-4 pb-16">
      <div className="preview-sheet min-h-full bg-card px-5 py-6">
        {/* CSS `zoom` (not font size): the prose spacing is in rem and must scale with the text. */}
        <div ref={wrapperRef} className="flow-root">
          <div ref={contentRef} className="prose-chat flow-root" style={{ zoom: controls.zoom }} data-testid="markdown-preview">
            <UserMarkdown content={text} renderMarkdownLink={renderLink} formatTextWithCitations={noCitations} />
          </div>
        </div>
      </div>
    </div>
  )
}
