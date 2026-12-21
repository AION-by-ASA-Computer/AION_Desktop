/**
 * Ported from AION_Agents chat-ui (`components/chat/GeneratedFileCard.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied with import paths rewritten to the desktop layout (ports/domain instead of the HTTP client).
 * Desktop change: `getFileMeta` moved to `@/chat/lib/file-meta`, shared with `AppliedDocuments`.
 */
import { useMemo, type MouseEvent } from "react";
import { Download, ExternalLink } from "lucide-react";
import { getFileMeta } from "@/chat/lib/file-meta";
import { cn } from "@/lib/cn";

export function GeneratedFileCard({
  filename,
  downloadUrl,
  className,
  onOpen,
}: {
  filename: string;
  downloadUrl?: string | null;
  className?: string;
  /**
   * Desktop addition (Phase 5, docs/piano-fase-5-dock.md T4): opens the file in the right dock's
   * file tab. Intercepts the click (the plain download link stays for right-click/save).
   */
  onOpen?: () => void;
}) {
  const handleClick = (e: MouseEvent) => {
    if (!onOpen) return
    // The dock preview owns the click; only prevent the navigation when we handle it.
    e.preventDefault()
    e.stopPropagation()
    onOpen()
  }

  const cleanName = useMemo(() => {
    const raw = filename.replace(/\\/g, "/");
    return raw.split("/").pop() || filename;
  }, [filename]);

  const meta = useMemo(() => getFileMeta(cleanName), [cleanName]);
  const Icon = meta.icon;

  const canPreviewInBrowser =
    meta.ext === "PDF" ||
    meta.ext === "HTML" ||
    meta.category === "Immagine";

  const cardContent = (
    <>
      {/* Icon and File Details */}
      <div className="flex items-center gap-3.5 min-w-0 flex-1">
        <div
          className={cn(
            "flex size-11 sm:size-12 shrink-0 items-center justify-center rounded-xl border transition-transform duration-200 group-hover:scale-105",
            meta.badgeClass,
          )}
          aria-hidden="true"
        >
          <Icon className={cn("size-5 sm:size-6", meta.iconColor)} />
        </div>

        <div className="min-w-0 flex-1">
          <p
            className="text-sm font-semibold text-foreground truncate tracking-tight leading-snug group-hover:underline group-hover:underline-offset-2"
            title={cleanName}
          >
            {cleanName}
          </p>
          <p className="mt-0.5 text-[11px] font-medium text-muted-foreground uppercase tracking-wider">
            {meta.category} {meta.ext ? `· ${meta.ext}` : ""}
          </p>
        </div>
      </div>

      {/* Action pill: visual affordance */}
      <div
        className={cn(
          "inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold shadow-2xs transition-all duration-200 pointer-events-none",
          meta.actionBtnClass,
        )}
      >
        {canPreviewInBrowser ? (
          <>
            <span>Apri</span>
            <ExternalLink size={13} className="shrink-0" aria-hidden="true" />
          </>
        ) : (
          <>
            <Download size={13} className="shrink-0" aria-hidden="true" />
            <span>Scarica</span>
          </>
        )}
      </div>
    </>
  );

  if (downloadUrl) {
    return (
      <a
        href={downloadUrl}
        target={canPreviewInBrowser ? "_blank" : undefined}
        rel="noopener noreferrer"
        download={!canPreviewInBrowser ? cleanName : undefined}
        onClick={handleClick}
        className={cn(
          "group relative flex items-center justify-between gap-3.5 rounded-2xl border p-3.5 sm:p-4 shadow-2xs backdrop-blur-md transition-all duration-200 cursor-pointer hover:shadow-xs active:scale-[0.99] select-none",
          meta.cardClass,
          className,
        )}
      >
        {cardContent}
      </a>
    );
  }

  return (
    <div
      role={onOpen ? "button" : undefined}
      tabIndex={onOpen ? 0 : undefined}
      onClick={onOpen ? handleClick : undefined}
      onKeyDown={
        onOpen
          ? (e) => {
              if (e.key === "Enter") onOpen()
            }
          : undefined
      }
      className={cn(
        "group relative flex items-center justify-between gap-3.5 rounded-2xl border p-3.5 sm:p-4 shadow-2xs backdrop-blur-md transition-all duration-200",
        onOpen && "cursor-pointer hover:shadow-xs active:scale-[0.99] select-none",
        meta.cardClass,
        className,
      )}
    >
      {cardContent}
    </div>
  );
}
