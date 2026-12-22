/**
 * Shared styling bits of the dock file-preview renderers (toolbar buttons, notice lines).
 *
 * Role: keeps the toolbars of the PDF/image/sheet/markdown renderers visually identical without
 * a component of their own. Used by every renderer under `dock/preview/` and by `FilePreview`.
 */

/** Ghost icon button of the preview header and of the floating view bar. */
export const PREVIEW_ICON_BUTTON =
  'flex items-center justify-center size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:opacity-30 disabled:cursor-not-allowed transition-colors'

/**
 * Space between a sheet and the edges of the canvas, and between two sheets, in screen px. The Word
 * and PDF renderers compute with it; the others use the matching Tailwind class (`p-4`).
 */
export const PREVIEW_GUTTER = 16

/** Thin informational strip under a toolbar (approximate rendering, truncated sheet, …). */
export const PREVIEW_NOTICE = 'shrink-0 border-b border-border/60 bg-card px-3 py-1.5 text-[11px] text-muted-foreground'
