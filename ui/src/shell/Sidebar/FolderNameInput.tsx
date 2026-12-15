/**
 * Inline text field used to create or rename a folder in the sidebar.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Changes: extracted into its own file.
 */
import { useState } from "react";
import { Check, Folder, X } from "lucide-react";

import { useT } from "@/i18n/use-t";
import { folderErrorMessage } from "./helpers";

/**
 * Inline text field used to create or rename a folder.
 *
 * `onSubmit` may reject (e.g. duplicate name): the error is shown below the
 * field and the field stays open so the user can fix the name.
 */
export function FolderNameInput({
  initial = "",
  placeholder,
  onSubmit,
  onCancel,
}: {
  initial?: string;
  placeholder?: string;
  onSubmit: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const t = useT();
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const name = value.trim();
    if (!name) {
      onCancel();
      return;
    }
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name);
    } catch (err) {
      setError(folderErrorMessage(err, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-0.5">
      <div className="flex items-center gap-1.5 rounded-xl border border-primary/30 bg-muted/40 px-2.5 py-1.5 shadow-[0_0_12px_rgba(var(--primary-rgb),0.08)]">
        <Folder className="h-4 w-4 shrink-0 fill-amber-400/60 text-amber-500" aria-hidden />
        <input
          type="text"
          value={value}
          maxLength={128}
          placeholder={placeholder}
          aria-label={placeholder}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void submit();
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel();
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-[0.929em] text-foreground placeholder:text-muted-foreground/70 focus:outline-none"
          autoFocus
          disabled={busy}
        />
        <button
          type="button"
          onClick={() => void submit()}
          className="rounded p-0.5 text-emerald-500 hover:text-emerald-400"
          title={t("btn.save")}
          aria-label={t("btn.save")}
        >
          <Check size={14} />
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded p-0.5 text-muted-foreground hover:text-foreground"
          title={t("btn.cancel")}
          aria-label={t("btn.cancel")}
        >
          <X size={14} />
        </button>
      </div>
      {error ? (
        <p role="alert" className="px-3 pt-1 text-[11px] text-rose-500">
          {error}
        </p>
      ) : null}
    </div>
  );
}
