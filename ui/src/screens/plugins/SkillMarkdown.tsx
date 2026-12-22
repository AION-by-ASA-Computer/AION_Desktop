/**
 * Safe Markdown view of a skill's instructions.
 *
 * Role: the readers of the Plugins page show the text of a `SKILL.md`, which for an imported or catalog plugin
 * is untrusted. react-markdown never renders raw HTML (no `rehype-raw`), and on top of that links and images
 * are flattened to text here: a click inside the webview must never navigate away from the app or load a
 * remote image. `##` headings carry the anchors of the outline (`skill-outline.ts`), so the section list beside
 * the text can jump to them. Headings, lists, code and tables are styled for reading.
 * Used by: `SkillDocument.tsx`, and the projects screens (`ProjectSidePanel.tsx`, `SoulEditorDialog.tsx`).
 */
import { Children, isValidElement, memo, useMemo, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

import { headingAnchor } from './skill-outline'

/** The text inside rendered Markdown children (emphasis and code included), to build a heading's anchor. */
function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) => (typeof child === 'string' || typeof child === 'number' ? String(child) : isValidElement<{ children?: ReactNode }>(child) ? textOf(child.props.children) : ''))
    .join('')
}

/** Elements that cannot navigate or fetch: links keep their text (the target in a tooltip), images their alt. */
function components(anchorPrefix: string): Components {
  return {
    a: ({ href, children }: { href?: string; children?: ReactNode }) => (
      <span title={href} className="underline decoration-foreground/30 underline-offset-[3px]">
        {children}
      </span>
    ),
    img: ({ alt }: { alt?: string }) => <span className="text-muted-foreground">{alt}</span>,
    // Anchored and offset below the sticky bar, so a jump from the outline does not hide the heading.
    h2: ({ children }: { children?: ReactNode }) => (
      <h2 id={headingAnchor(anchorPrefix, textOf(children))} className="scroll-mt-[76px]">
        {children}
      </h2>
    ),
    table: ({ children }: { children?: ReactNode }) => (
      <div className="my-4 overflow-x-auto rounded-xl border border-border">
        <table className="w-full border-collapse text-[13px] [&_td]:border-t [&_td]:border-border [&_td]:px-3 [&_td]:py-2 [&_th]:bg-muted/60 [&_th]:px-3 [&_th]:py-2 [&_th]:text-left [&_th]:font-semibold">{children}</table>
      </div>
    ),
  }
}

/** Utility classes for the rendered elements (a plain wrapper: no typography plugin is installed). */
const WRAPPER =
  'max-w-[72ch] text-[14.5px] leading-[1.7] text-foreground ' +
  '[&_p]:my-4 [&_ol]:my-4 [&_ol]:list-decimal [&_ol]:pl-[22px] [&_ul]:my-4 [&_ul]:list-disc [&_ul]:pl-[22px] [&_li]:mb-2 [&_li]:pl-1 [&_li::marker]:text-muted-foreground ' +
  '[&_strong]:font-semibold ' +
  '[&_h1]:mb-3 [&_h1]:mt-10 [&_h1]:text-[19px] [&_h1]:font-semibold [&_h1]:tracking-[-0.01em] ' +
  '[&_h2]:mb-3 [&_h2]:mt-10 [&_h2]:text-[17px] [&_h2]:font-semibold [&_h2]:tracking-[-0.01em] ' +
  '[&_h3]:mb-2 [&_h3]:mt-7 [&_h3]:text-[15px] [&_h3]:font-semibold ' +
  '[&_hr]:my-8 [&_hr]:border-border ' +
  '[&_blockquote]:my-4 [&_blockquote]:rounded-xl [&_blockquote]:bg-muted/50 [&_blockquote]:px-4 [&_blockquote]:py-3 [&_blockquote]:text-muted-foreground ' +
  '[&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.86em] ' +
  '[&_pre]:my-4 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/60 [&_pre]:px-4 [&_pre]:py-3 [&_pre]:font-mono [&_pre]:text-[12.5px] [&_pre]:leading-relaxed ' +
  '[&>:first-child]:mt-0'

/**
 * Renders `text` as GitHub-flavoured Markdown, without raw HTML, links or images.
 *
 * @param anchorPrefix prefix of the heading anchors; must match the one given to `skillOutline` (default `md`)
 */
export const SkillMarkdown = memo(function SkillMarkdown({ text, anchorPrefix = 'md' }: { text: string; anchorPrefix?: string }) {
  const parts = useMemo(() => components(anchorPrefix), [anchorPrefix])
  return (
    <div className={WRAPPER}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={parts}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
