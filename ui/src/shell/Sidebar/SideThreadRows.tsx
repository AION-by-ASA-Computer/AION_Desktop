/**
 * Side threads nested under their parent chat in the sidebar.
 *
 * Ported from AION_Agents chat-ui (`components/layout/ThreadSidebar.tsx`, commit c860fcd, Apache-2.0),
 * where the list is written inline in `ConversationRow`; see docs/ui-port-manifest.md. Changes: the
 * rows come from the `sideThreads` port, and a thread that is answering shows a pulsing dot, because
 * here several threads can work while another chat is open.
 *
 * Mounted by `ConversationRow` only while its dropdown is open, so a closed row costs no query.
 */
import { useEffect, useState } from "react";
import { MessageSquareQuote } from "lucide-react";

import { useData } from "@/data/data-context";
import type { ConversationSummary, SideThreadSummary } from "@/domain/entities";
import { cn } from "@/lib/cn";
import { useConversationStreaming } from "@/lib/stream-activity";
import { Link } from "@/router";

/** One thread: opens it as a full-page chat (the dock panel belongs to the parent's own page). */
function SideThreadRow({
  thread,
  active,
  onSelect,
}: {
  thread: SideThreadSummary;
  active: boolean;
  onSelect?: (id: string) => void;
}) {
  const processing = useConversationStreaming(thread.id);
  const label = thread.title?.trim() || thread.anchor.quote;
  return (
    <li>
      <Link
        href={`/c/${thread.id}`}
        onClick={(e) => {
          if (onSelect) {
            e.preventDefault();
            onSelect(thread.id);
          }
        }}
        title={label}
        aria-current={active ? "page" : undefined}
        aria-busy={processing || undefined}
        className={cn(
          "flex items-center gap-1.5 rounded-lg px-2 py-1 text-xs transition-colors",
          active
            ? "bg-foreground/[0.07] font-medium text-foreground dark:bg-white/[0.09]"
            : "text-foreground/70 hover:bg-muted/60 hover:text-foreground dark:hover:bg-white/[0.06]",
        )}
      >
        <MessageSquareQuote className="h-3 w-3 shrink-0 opacity-70" aria-hidden />
        <span className="truncate">{label}</span>
        {processing ? (
          <span className="ml-auto h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden />
        ) : null}
      </Link>
    </li>
  );
}

/**
 * The threads of `parent`, read when mounted and again every time the sidebar list is refreshed
 * (`parent` is then a new object), so new threads and titles appear without a dedicated event.
 */
export function SideThreadRows({
  parent,
  currentId,
  onSelectConversation,
}: {
  parent: ConversationSummary;
  /** Id of the open chat, to mark the thread that is open as a page. */
  currentId: string;
  onSelectConversation?: (id: string) => void;
}) {
  const { sideThreads } = useData();
  const [rows, setRows] = useState<SideThreadSummary[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    sideThreads
      .list(parent.id)
      .then((list) => {
        if (!cancelled) setRows(list);
      })
      // Leave what is on screen; an empty list rather than an endless "…" on the first read.
      .catch(() => {
        if (!cancelled) setRows((old) => old ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [parent, sideThreads]);

  return (
    <ul className="mb-1 ml-4 mt-0.5 space-y-0.5 border-l border-sidebar-border pl-2">
      {rows === null ? (
        <li className="px-2 py-1 text-[11px] text-muted-foreground">…</li>
      ) : (
        rows.map((thread) => (
          <SideThreadRow
            key={thread.id}
            thread={thread}
            active={thread.id === currentId}
            onSelect={onSelectConversation}
          />
        ))
      )}
    </ul>
  );
}
