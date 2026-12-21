/**
 * Shared styling bits of the dock file-preview renderers (toolbar buttons, notice lines).
 *
 * Role: keeps the toolbars of the PDF/image/sheet/markdown renderers visually identical without
 * a component of their own. Used by every renderer under `dock/preview/` and by `FilePreview`.
 */

/** Ghost icon button of the preview toolbars (same look as the vendor PDF viewer buttons). */
export const PREVIEW_ICON_BUTTON =
  'flex items-center justify-center w-7 h-7 rounded-md text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-30 disabled:cursor-not-allowed transition-colors'

/** Thin informational strip under a toolbar (approximate rendering, truncated sheet, …). */
export const PREVIEW_NOTICE = 'shrink-0 border-b border-border/60 bg-muted/30 px-3 py-1.5 text-[11px] text-muted-foreground'
