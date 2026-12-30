/**
 * "Export chat" dialog, opened from the chat header (next to the right panel toggle) and from the
 * chat's "..." menu in the sidebar.
 *
 * Ported from AION_Agents chat-ui (`components/chat/ExportChatDialog.tsx`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Changed: the document is no longer fetched from the AION server; it
 * comes from an injected `ChatExporter` (`shell/chat-export.ts`), and there are no user id / token.
 *
 * Questions, answers and the uploaded / generated files are always exported; the user may add the
 * model reasoning and the tool calls (both off by default). The result is saved with the native dialog of the
 * shell (`FilesPort.savePdf`); only in a plain browser, which has none, through an object URL.
 * Rendered in a portal: the header uses `backdrop-filter`, which would trap a `position: fixed`
 * overlay inside it.
 */
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { FileDown, Loader2 } from "lucide-react";

import { ModalShell, primaryBtn, secondaryBtn } from "@/components/ui/ModalShell";
import { Switch } from "@/components/ui/Switch";
import { useData } from "@/data/data-context";
import { getLocale } from "@/i18n/i18n-store";
import { useT } from "@/i18n/use-t";
import { ChatExportEmptyError, type ChatExporter } from "@/shell/chat-export";

/** File name for the download: chat title (filesystem-safe) + today. */
function pdfFileName(title: string | null | undefined): string {
  // Control characters are stripped on purpose: they are invalid in file names on every OS.
  const base = (title || "chat")
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  const day = new Date().toISOString().slice(0, 10);
  return `${base || "chat"}-${day}.pdf`;
}

/** Save a Blob as a file through a temporary object URL. */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Give the browser a moment to start the download before revoking.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ExportChatDialog({
  conversationId,
  title,
  exporter,
  onClose,
}: {
  conversationId: string;
  /** Chat title, used for the file name. */
  title?: string | null;
  /** Builds the document (injected, see `shell/chat-export.ts`). */
  exporter: ChatExporter;
  onClose: () => void;
}) {
  const t = useT();
  const { files } = useData();
  const [includeReasoning, setIncludeReasoning] = useState(false);
  const [includeTools, setIncludeTools] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Escape closes; an in-flight export is aborted when the dialog goes away.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      abortRef.current?.abort();
    };
  }, [onClose]);

  const download = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const blob = await exporter(
        conversationId,
        {
          includeReasoning,
          includeTools,
          lang: getLocale(),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        },
        ac.signal,
      );
      if (ac.signal.aborted) return;
      if (files.savePdf) {
        const saved = await files.savePdf(pdfFileName(title), new Uint8Array(await blob.arrayBuffer()));
        // Save dialog closed without choosing: stay here, the user may want other options.
        if (saved === null) return;
      } else {
        saveBlob(blob, pdfFileName(title));
      }
      onClose();
    } catch (e) {
      if (ac.signal.aborted) return;
      setError(e instanceof ChatExportEmptyError ? t("chat_export.empty") : t("chat_export.error"));
    } finally {
      if (!ac.signal.aborted) setBusy(false);
    }
  };

  return createPortal(
    <ModalShell
      icon={<FileDown className="h-5 w-5" aria-hidden />}
      title={t("chat_export.title")}
      subtitle={t("chat_export.subtitle")}
      closeLabel={t("btn.close")}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryBtn}>
            {t("btn.cancel")}
          </button>
          <button type="button" onClick={() => void download()} disabled={busy} className={primaryBtn} autoFocus>
            {busy ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            ) : (
              <FileDown className="h-3.5 w-3.5" aria-hidden />
            )}
            {busy ? t("chat_export.downloading") : t("chat_export.download")}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <p className="text-sm leading-relaxed text-muted-foreground">{t("chat_export.always")}</p>
        <div className="space-y-4">
          <Switch
            checked={includeReasoning}
            onChange={setIncludeReasoning}
            disabled={busy}
            label={t("chat_export.reasoning")}
            description={t("chat_export.reasoning_desc")}
          />
          <Switch
            checked={includeTools}
            onChange={setIncludeTools}
            disabled={busy}
            label={t("chat_export.tools")}
            description={t("chat_export.tools_desc")}
          />
        </div>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
      </div>
    </ModalShell>,
    document.body,
  );
}
