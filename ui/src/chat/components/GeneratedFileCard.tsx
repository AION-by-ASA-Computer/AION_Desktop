/**
 * Ported from AION_Agents chat-ui (`components/chat/GeneratedFileCard.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied with import paths rewritten to the desktop layout (ports/domain instead of the HTTP client).
 * Desktop change: `getFileMeta` moved to `@/chat/lib/file-meta`, shared with `AppliedDocuments`.
 * Desktop change: the card wraps on narrow columns (the chat shrinks a lot with the dock open).
 * Desktop change: the file is already on this computer, so the action is "Apri" (default app, or
 * shown in Finder/Explorer), not "Scarica"; clicking the rest of the card previews it in the dock.
 */
import { useMemo, useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import { getFileMeta } from "@/chat/lib/file-meta";
import { useT } from "@/i18n/use-t";
import { cn } from "@/lib/cn";

export function GeneratedFileCard({
  filename,
  downloadUrl,
  className,
  onOpen,
  onOpenExternal,
}: {
  filename: string;
  downloadUrl?: string | null;
  className?: string;
  /**
   * Desktop addition (Phase 5, docs/piano-fase-5-dock.md T4): previews the file in the right dock's
   * file tab when the card is clicked.
   */
  onOpen?: () => void;
  /**
   * Desktop addition: the "Apri" button (see `sessionOpenFile`). Absent in the browser preview,
   * where the button is a plain download link on `downloadUrl`.
   */
  onOpenExternal?: () => Promise<void>;
}) {
  const t = useT();
  const [failed, setFailed] = useState(false);

  /** Runs "Apri"; it only fails when the file is gone or cannot even be shown. */
  const openExternal = () => {
    setFailed(false);
    void onOpenExternal?.().catch(() => setFailed(true));
  };

  const cleanName = useMemo(() => {
    const raw = filename.replace(/\\/g, "/");
    return raw.split("/").pop() || filename;
  }, [filename]);

  const meta = useMemo(() => getFileMeta(cleanName), [cleanName]);
  const Icon = meta.icon;

  // Shared look of the action (button or fallback link); `relative` lifts it above the preview overlay.
  const actionClass = cn(
    "focus-ring relative ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold shadow-2xs transition-all duration-200",
    meta.actionBtnClass,
  );

  return (
    <div
      className={cn(
        "group relative flex flex-wrap items-center justify-between gap-3.5 rounded-2xl border p-3.5 sm:p-4 shadow-2xs backdrop-blur-md transition-all duration-200",
        onOpen && "select-none hover:shadow-xs",
        meta.cardClass,
        className,
      )}
    >
      {/* Icon and File Details */}
      {/* `basis-48` is the room the name needs: with less than that next to the action, the action
          wraps to a second line instead of squeezing the text to one letter per line. */}
      <div className="flex min-w-0 flex-1 basis-48 items-center gap-3.5">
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
            className="text-sm font-semibold text-foreground truncate tracking-tight leading-snug"
            title={cleanName}
          >
            {cleanName}
          </p>
          <p className="mt-0.5 text-[11px] font-medium text-muted-foreground uppercase tracking-wider truncate">
            {meta.category} {meta.ext ? `· ${meta.ext}` : ""}
          </p>
        </div>
      </div>

      {/* Clicking anywhere on the card previews the file. An overlay button, not a wrapper, because
          the action below is interactive too and cannot be nested inside another button. */}
      {onOpen ? (
        <button
          type="button"
          className="focus-ring absolute inset-0 cursor-pointer rounded-2xl"
          aria-label={t("desktop.documents.preview", { name: cleanName })}
          title={cleanName}
          onClick={onOpen}
        />
      ) : null}

      {onOpenExternal ? (
        <button type="button" className={actionClass} onClick={openExternal}>
          <ExternalLink size={13} className="shrink-0" aria-hidden="true" />
          <span>{t("desktop.documents.open")}</span>
        </button>
      ) : downloadUrl ? (
        <a href={downloadUrl} download={cleanName} rel="noopener noreferrer" className={actionClass}>
          <Download size={13} className="shrink-0" aria-hidden="true" />
          <span>{t("desktop.documents.download")}</span>
        </a>
      ) : null}

      {failed ? (
        <p role="alert" className="w-full text-xs text-amber-800 dark:text-amber-300">
          {t("desktop.documents.errors.open")}
        </p>
      ) : null}
    </div>
  );
}
