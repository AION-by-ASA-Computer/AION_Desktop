/**
 * User-bubble markdown renderer and the link renderer shared with the assistant timeline.
 *
 * Role: the user bubble (here) and the assistant text (inside `TurnTimeline`) both render
 * GitHub-flavoured markdown with math (KaTeX), code blocks (shiki) and mermaid diagrams; shiki and
 * mermaid are loaded on demand inside `MarkdownCodeBlock`/`MermaidBlock`, so they stay out of the
 * main bundle (KaTeX is a markdown plugin and must be present at first render).
 * `useMarkdownLink` builds the `<a>` renderer: citation pills that scroll to the sources bar, and
 * links to a file of this computer (shown in Finder / File Explorer) and plain external links.
 * Derived from `UserMessageMarkdown` and `renderMarkdownLink` of the
 * vendor `components/chat/ChatWorkspace.tsx` (commit c860fcd, Apache-2.0); the Knowledge Hub file
 * links were dropped (the desktop has no Knowledge Hub), so a relative link renders as plain text.
 * Full file paths written in the text are linked too (`rehypeLocalPaths` + `LocalPathText`).
 * Used by: `UserMessage` (user bubble) and `AssistantTurn` (through `TurnTimeline`).
 */
import { memo, useCallback, useMemo, type ComponentProps, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'

import { LocalPathText, RevealPathButton } from '@/chat/components/LocalPathText'
import { markdownCodeComponents } from '@/chat/markdown/markdownCodeComponents'
import { rehypeBreakableCells } from '@/chat/markdown/rehypeBreakableCells'
import { LOCAL_PATH_TAG, rehypeLocalPaths } from '@/chat/markdown/rehypeLocalPaths'
import { linkedLocalPath, markdownUrlTransform } from '@/chat/markdown/localPathLinks'
import { SafeErrorBoundary } from '@/components/ui/ErrorBoundary'
import { useT } from '@/i18n/use-t'

/** Props of the anchor renderer react-markdown calls for every `[text](href)`. */
export type MarkdownLinkRenderer = NonNullable<ComponentProps<typeof ReactMarkdown>['components']>['a']

/** KaTeX options: never throw on bad TeX (the model often emits half-written formulas while streaming). */
const KATEX_PLUGINS = [[rehypeKatex, { throwOnError: false, strict: false }]] as never

/** Rehype plugins of the user bubble: long-path table cells are marked before KaTeX expands the math. */
const USER_REHYPE_PLUGINS = [rehypeBreakableCells, rehypeLocalPaths, ...(KATEX_PLUGINS as unknown[])] as never

/**
 * Build the link renderer. Citation markers (`#source-<msg>-<n>`, or a bare numeric label that
 * links to a URL) become a small pill that scrolls to and highlights the matching source card;
 * a link to an absolute path or `file://` URL reveals that file; any other relative (non-URL) link
 * has nowhere to go on the desktop and renders as plain text.
 */
export function useMarkdownLink(): MarkdownLinkRenderer {
  const t = useT()
  return useCallback(
    // react-markdown passes the hast `node` too; it must not reach the DOM element.
    ({ node: _node, className, href, children, ...props }: Record<string, unknown> & { href?: string; children?: ReactNode; className?: string }) => {
      void _node
      const childText = String(children ?? '').trim()
      const isNumericCitationLabel = /^\d{1,3}$/.test(childText)
      const isSourceAnchor = href?.startsWith('#source-')
      const isLegacyNumericUrl = isNumericCitationLabel && href && /^https?:\/\//i.test(href)
      if (isSourceAnchor || isLegacyNumericUrl) {
        return (
          <a
            href={href}
            className="inline-flex items-center justify-center min-w-5 h-5 ml-0.5 px-1 text-[0.714em] font-semibold transition-all duration-300 bg-primary/10 hover:bg-primary hover:text-primary-foreground rounded-full text-primary align-super no-underline shadow-sm"
            title={t('chat.go_to_source')}
            onClick={(e) => {
              e.preventDefault()
              let sourceHref = href || ''
              // A bare numeric link carries no message id: take it from the enclosing message element.
              if (!sourceHref.startsWith('#source-') && isLegacyNumericUrl) {
                const msgEl = (e.currentTarget as HTMLElement).closest('[data-message-id]')
                const mid = msgEl?.getAttribute('data-message-id')
                if (mid) sourceHref = `#source-${mid}-${childText}`
              }
              const el = document.getElementById(sourceHref.replace('#', ''))
              if (el) {
                el.scrollIntoView({ behavior: 'smooth', block: 'center' })
                const ring = ['ring-2', 'ring-primary', 'ring-offset-2', 'ring-offset-background']
                el.classList.add(...ring)
                setTimeout(() => el.classList.remove(...ring), 1500)
              }
            }}
            {...props}
          >
            {children}
          </a>
        )
      }

      const localPath = linkedLocalPath(href)
      if (localPath) return <RevealPathButton path={localPath}>{children}</RevealPathButton>

      const isRelative =
        href && !/^(https?:|mailto:|tel:|#)/i.test(href)
      if (isRelative) return <span className={className}>{children}</span>

      return (
        <a href={href} className={className} target="_blank" rel="noopener noreferrer" {...props}>
          {children}
        </a>
      )
    },
    [t],
  ) as MarkdownLinkRenderer
}

/** Plain-text fallback when markdown rendering throws (bad math, odd HTML): never lose the message. */
function PlainFallback({ text }: { text: string }) {
  return <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">{text}</div>
}

type CommonProps = {
  content: string
  renderMarkdownLink: MarkdownLinkRenderer
  /** Turns `[1]` markers into source anchors (scoped to the message). */
  formatTextWithCitations: (text: string) => string
}

/** Markdown of a user bubble (tables get a scroll wrapper; code is never "streaming"). */
export const UserMarkdown = memo(function UserMarkdown({
  content,
  renderMarkdownLink,
  formatTextWithCitations,
}: CommonProps) {
  const components = useMemo<Components>(
    () => ({
      table: ({ node: _node, ...props }) => {
        void _node
        return (
          <div className="table-wrapper">
            <table {...props} />
          </div>
        )
      },
      ...markdownCodeComponents(),
      a: renderMarkdownLink,
      [LOCAL_PATH_TAG]: LocalPathText,
    }),
    [renderMarkdownLink],
  )
  const text = formatTextWithCitations(content)
  return (
    <SafeErrorBoundary fallback={<PlainFallback text={text} />}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={USER_REHYPE_PLUGINS}
        disallowedElements={['script']}
        unwrapDisallowed
        urlTransform={markdownUrlTransform}
        components={components}
      >
        {text}
      </ReactMarkdown>
    </SafeErrorBoundary>
  )
})
