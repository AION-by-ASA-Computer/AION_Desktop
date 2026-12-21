/**
 * Markdown renderer of the dock file preview, with a "rendered / source" toggle.
 *
 * Role: renders `.md` files of the chat with the same pipeline as the chat bubbles
 * (`UserMarkdown`: GFM tables, KaTeX math, shiki code, mermaid), so a report the agent wrote looks
 * in the dock exactly as it would in the conversation. Citation markers mean nothing outside a
 * message, so the citation formatter is the identity.
 * Used by: `dock/FilePreview.tsx`.
 */
import { useState } from 'react'
import { Code2, Eye } from 'lucide-react'

import { UserMarkdown, useMarkdownLink } from '@/chat/components/ChatMarkdown'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { TextPreview } from './TextPreview'

/** Markdown files carry no chat citations: leave the text untouched. */
const noCitations = (text: string) => text

/** @param text the decoded markdown source */
export function MarkdownPreview({ text }: { text: string }) {
  const t = useT()
  const renderLink = useMarkdownLink()
  const [source, setSource] = useState(false)

  const tab = (active: boolean) =>
    cn(
      'flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors',
      active ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
    )

  return (
    <>
      <div className="flex shrink-0 items-center gap-1 border-b border-border/60 px-3 py-1">
        <button type="button" className={tab(!source)} aria-pressed={!source} onClick={() => setSource(false)}>
          <Eye size={12} />
          {t('dock.file.view_rendered')}
        </button>
        <button type="button" className={tab(source)} aria-pressed={source} onClick={() => setSource(true)}>
          <Code2 size={12} />
          {t('dock.file.view_source')}
        </button>
      </div>
      {source ? (
        <TextPreview text={text} />
      ) : (
        <div className="prose-chat min-h-0 flex-1 overflow-auto px-4 py-3" data-testid="markdown-preview">
          <UserMarkdown content={text} renderMarkdownLink={renderLink} formatTextWithCitations={noCitations} />
        </div>
      )}
    </>
  )
}
