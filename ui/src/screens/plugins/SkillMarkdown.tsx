/**
 * Safe Markdown view of a skill's instructions.
 *
 * Role: the reader of the Plugins page shows the text of a `SKILL.md`, which for an imported plugin is
 * untrusted. react-markdown never renders raw HTML (no `rehype-raw`), and on top of that links and
 * images are flattened to text here: a click inside the webview must never navigate away from the app
 * or load a remote image. Headings, lists, code and tables are styled to match the reader.
 * Used by: `PluginReader.tsx`.
 */
import { memo, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'

/** Elements that cannot navigate or fetch: links keep their text (the target in a tooltip), images their alt. */
const COMPONENTS: Components = {
  a: ({ href, children }: { href?: string; children?: ReactNode }) => (
    <span title={href} className="underline decoration-border underline-offset-2">
      {children}
    </span>
  ),
  img: ({ alt }: { alt?: string }) => <span className="text-muted-foreground">{alt}</span>,
  table: ({ children }: { children?: ReactNode }) => (
    <div className="my-3 overflow-x-auto">
      <table className="w-full border-collapse text-[13px] [&_td]:border [&_td]:border-border [&_td]:px-3 [&_td]:py-1.5 [&_th]:border [&_th]:border-border [&_th]:bg-muted/60 [&_th]:px-3 [&_th]:py-1.5 [&_th]:text-left">{children}</table>
    </div>
  ),
}

/** Utility classes for the rendered elements (a plain wrapper: no typography plugin is installed). */
const WRAPPER =
  'max-w-[68ch] text-sm leading-[1.65] text-foreground ' +
  '[&_p]:my-3 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-[22px] [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-[22px] [&_li]:mb-2 ' +
  '[&_h1]:mb-2 [&_h1]:mt-6 [&_h1]:text-lg [&_h1]:font-semibold [&_h2]:mb-2 [&_h2]:mt-6 [&_h2]:text-base [&_h2]:font-semibold [&_h3]:mb-2 [&_h3]:mt-6 [&_h3]:text-base [&_h3]:font-semibold ' +
  '[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:border-border [&_blockquote]:pl-4 [&_blockquote]:text-muted-foreground ' +
  '[&_:not(pre)>code]:rounded-md [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1.5 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-[0.88em] ' +
  '[&_pre]:my-3 [&_pre]:overflow-x-auto [&_pre]:rounded-xl [&_pre]:border [&_pre]:border-border [&_pre]:bg-muted/60 [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-[12.5px] ' +
  '[&>:first-child]:mt-0'

/** Renders `text` as GitHub-flavoured Markdown, without raw HTML, links or images. */
export const SkillMarkdown = memo(function SkillMarkdown({ text }: { text: string }) {
  return (
    <div className={WRAPPER}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
