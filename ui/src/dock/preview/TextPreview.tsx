/**
 * Plain-text renderer of the dock file preview (code, json, logs, …): a mono `<pre>` that wraps
 * long lines, like the artifact preview. Used by `dock/FilePreview.tsx` and `MarkdownPreview`
 * (source view).
 */
export function TextPreview({ text }: { text: string }) {
  return (
    <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-words p-3 font-mono text-[0.786em] leading-relaxed text-foreground/90">
      {text}
    </pre>
  )
}
