/**
 * Ported from AION_Agents chat-ui (`components/chat/ElicitationCard.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied with import paths rewritten to the desktop layout (ports/domain instead of the HTTP client).
 * Desktop addition: questions of the app's own permissions (`seg.permission`) have their own title and body
 * (`PermissionDetails`); buttons, states and the final notice are the same. For a command, the agent's
 * plain-words description is the text that stands out, on the card and in the notice. The tool is shown by its readable
 * name (`chat/lib/tool-names.ts`), the raw one in the tooltip.
 */
/**
 * Approval request of a remote MCP server (form elicitation), e.g. Gmail asking
 * "allow the agent to read these emails?".
 *
 * Two shapes, same component in the normal and compact timeline views:
 * - pending: a card with the server's own Markdown message and one button per
 *   choice the server offered (labels verbatim: Google asks clients not to
 *   hardcode them). A click posts the answer; the waiting tool call resumes
 *   (`src/runtime/elicitation_wait_registry.py`).
 * - resolved: a one-line notice ("Permission granted / denied / no answer")
 *   that follows the tools view mode like any other step: hidden = not shown,
 *   partial = the line, full = the line plus its details, compact = folded into
 *   the activity trail by `TurnTimeline` (see `ElicitationNotice`). A pending
 *   card is shown in every mode: the agent is blocked until it is answered. The backend timeline persists it without
 *   the message (`TimelineBuilder._apply_elicitation_event`), so it survives a
 *   reload; a persisted card still "pending" (stream cut) reads as unanswered.
 */

import { toolDisplayName } from "@/chat/lib/tool-names";
import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { Clock, Loader2, ShieldCheck, ShieldQuestion, ShieldX } from "lucide-react";

import { cn } from "@/lib/cn";
import { useT } from "@/i18n/use-t";
import { useData } from "@/data/data-context";
import { PermissionDetails } from "@/chat/components/PermissionDetails";
import { visibleText } from "@/chat/lib/visible-text";
import { permissionSubject, permissionTitleKey } from "@/chat/lib/permission-text";
import type { ElicitationSegment } from "@/domain/sse/types";
import { isElicitationResolved } from "@/domain/sse/splitCompactTurn";
import { isDenyValue, outcomeOf, type Outcome } from "@/chat/lib/elicitation-outcome";
import type { ToolsViewMode } from "@/chat/components/WebResearchViews";

/** "gmail" -> "Gmail": registry slugs are lowercase, the UI shows a name. */
function serverName(slug: string): string {
  const s = slug.replace(/[_-]+/g, " ").trim();
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : slug;
}

const OUTCOME_STYLE: Record<Outcome, { icon: typeof ShieldCheck; tone: string; iconTone: string }> = {
  granted: {
    icon: ShieldCheck,
    tone: "border-emerald-600/25 bg-emerald-500/[0.06]",
    iconTone: "text-emerald-600 dark:text-emerald-400",
  },
  denied: {
    icon: ShieldX,
    tone: "border-destructive/25 bg-destructive/[0.05]",
    iconTone: "text-destructive",
  },
  unanswered: {
    icon: Clock,
    tone: "border-border/60 bg-muted/30",
    iconTone: "text-muted-foreground",
  },
};

/**
 * The quiet one-line record of a resolved approval: icon, outcome, what was asked and the chosen label.
 * Used by the card (partial / full views) and by `CompactTurnActivity` (compact view).
 *
 * @param sentChoice choice just sent from this card, before the backend's "resolved" event arrives.
 * @param detailed full view: also shows the body of the request (arguments / server message) under the line.
 */
export function ElicitationNotice({
  seg,
  sentChoice = null,
  detailed = false,
}: {
  seg: ElicitationSegment;
  sentChoice?: string | null;
  detailed?: boolean;
}) {
  const t = useT();
  const outcome = outcomeOf(seg, sentChoice);
  if (!outcome) return null;
  const permission = seg.permission;
  const name = serverName(seg.server);
  const style = OUTCOME_STYLE[outcome];
  const Icon = style.icon;
  const choice = seg.choice ?? sentChoice;
  const choiceLabel =
    seg.choiceLabel || seg.options.find((o) => o.value === choice)?.label || null;
  return (
    <div className="max-w-2xl">
      <div
        className={cn(
          "inline-flex max-w-2xl flex-wrap items-center gap-x-2 gap-y-0.5 rounded-lg border px-2.5 py-1.5 text-[0.857em] leading-snug",
          style.tone,
        )}
        role="status"
      >
        <Icon className={cn("size-3.5 shrink-0", style.iconTone)} strokeWidth={2.2} aria-hidden />
        <span className="font-medium text-foreground">{t(`chat.elicitation.${outcome}`)}</span>
        <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <span aria-hidden className="text-muted-foreground/50">·</span>
          {permission ? (
            permission.description ? (
              // The tooltip keeps the real command within reach of the sentence that describes it.
              <span className="max-w-[24rem] truncate" title={visibleText(permission.command ?? "")}>
                {permissionSubject(permission)}
              </span>
            ) : (
              <code className="max-w-[24rem] truncate font-mono text-[0.92em]" title={permissionSubject(permission)}>
                {permissionSubject(permission)}
              </code>
            )
          ) : (
            <span>{name}</span>
          )}
          {seg.toolName && !permission ? (
            <>
              <span aria-hidden className="text-muted-foreground/50">·</span>
              <code className="truncate font-mono text-[0.92em]">{seg.toolName}</code>
            </>
          ) : null}
          {outcome === "granted" && choiceLabel ? (
            <>
              <span aria-hidden className="text-muted-foreground/50">·</span>
              <span>{choiceLabel}</span>
            </>
          ) : null}
        </span>
      </div>
      {detailed && permission ? (
        <div className="mt-1 text-[0.857em]">
          <PermissionDetails request={permission} expanded />
        </div>
      ) : null}
      {detailed && !permission && seg.message ? (
        <div className="prose-chat mt-1 max-h-56 overflow-y-auto rounded-lg bg-background/70 px-3 py-2 text-[0.857em] ring-1 ring-border/50">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{seg.message}</ReactMarkdown>
        </div>
      ) : null}
    </div>
  );
}

type Props = {
  seg: ElicitationSegment;
  conversationId?: string;
  /** Tools view mode: decides how a RESOLVED card is shown (a pending one is always shown). */
  toolsView?: ToolsViewMode;
};

export function ElicitationCard({ seg, conversationId, toolsView = "partial" }: Props) {
  const t = useT();
  // The approval is answered through the chat port (pi extension UI response), not over HTTP.
  const { chat } = useData();
  const [sending, setSending] = useState<string | null>(null);
  const [sentChoice, setSentChoice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const permission = seg.permission;
  const name = serverName(seg.server);
  const heading = permission
    ? // The exact name, not the prettified one: it is what gets approved.
      t(permissionTitleKey(permission))
    : t("chat.elicitation.heading", { server: name });
  /** What the agent says its command does; the title then only introduces it. */
  const description = permission?.description ? visibleText(permission.description) : null;
  const outcome = outcomeOf(seg, sentChoice);

  async function choose(value: string) {
    if (!conversationId || sending) return;
    setSending(value);
    setError(null);
    try {
      // "Don't allow" is also an `accept` carrying DENY_ONCE: that is how the
      // spec expresses an explicit denial (decline/cancel mean "dismissed").
      await chat.answerElicitation(conversationId, seg.id, { action: "accept", choice: value });
      setSentChoice(value);
    } catch (e) {
      const code = e instanceof Error ? e.message : "";
      setError(
        code.includes("expired")
          ? t("chat.elicitation.error_expired")
          : code === "already_answered"
            ? t("chat.elicitation.error_answered")
            : t("chat.elicitation.error_generic"),
      );
    } finally {
      setSending(null);
    }
  }

  // Resolved: follows the tools view mode (a pending card never reaches this branch's hidden case,
  // and the instant after a click `isElicitationResolved` is still false, so the card stays visible).
  if (outcome) {
    if (toolsView === "hidden" && isElicitationResolved(seg)) return null;
    return (
      <ElicitationNotice
        seg={seg}
        sentChoice={sentChoice}
        detailed={toolsView === "full" && isElicitationResolved(seg)}
      />
    );
  }

  const allowOptions = seg.options.filter((o) => !isDenyValue(o.value));
  const denyOptions = seg.options.filter((o) => isDenyValue(o.value));

  return (
    <div
      className="max-w-2xl rounded-xl border border-amber-500/35 bg-amber-500/[0.04] text-[0.857em] shadow-[0_1px_2px_hsl(var(--foreground)/0.04),0_4px_14px_-6px_hsl(38_92%_50%/0.18)]"
      role="group"
      aria-label={description ? `${heading} ${description}` : heading}
    >
      <div className="flex items-center gap-3 px-3 pt-2.5">
        <span
          className="flex size-8 shrink-0 items-center justify-center rounded-full bg-amber-500/12 text-amber-700 ring-1 ring-amber-500/25 dark:text-amber-300"
          aria-hidden
        >
          <ShieldQuestion className="size-4" strokeWidth={1.9} />
        </span>
        <span className="min-w-0 flex-1">
          <span className={cn("block leading-snug", description ? "text-muted-foreground" : "font-semibold text-foreground")}>
            {heading}
          </span>
          {description ? (
            <span className="mt-0.5 block text-[1.08em] font-semibold leading-snug text-foreground [overflow-wrap:anywhere]">
              {description}
            </span>
          ) : null}
          {/* For files and commands the body says it all: the name of pi's own tool would only be jargon. */}
          {permission?.kind === "path" || permission?.kind === "command" ? null : (
            <span className="mt-0.5 flex min-w-0 items-center gap-1.5 leading-snug text-muted-foreground">
              <span className="shrink-0">{t(permission ? "desktop.permissions.card.toolLabel" : "chat.elicitation.wants")}</span>
              <code className="truncate font-mono text-[0.92em] text-foreground/80" title={seg.toolName}>{toolDisplayName(seg.toolName, t)}</code>
            </span>
          )}
        </span>
      </div>

      {permission ? <PermissionDetails request={permission} explainIn={conversationId} /> : null}

      {seg.message ? (
        <div className="prose-chat mx-3 mt-2.5 max-h-56 overflow-y-auto rounded-lg bg-background/70 px-3 py-2 ring-1 ring-border/50">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{seg.message}</ReactMarkdown>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-2 px-3 pb-3 pt-3">
        {allowOptions.map((opt, i) => (
          <button
            key={opt.value}
            type="button"
            disabled={Boolean(sending) || !conversationId}
            onClick={() => void choose(opt.value)}
            className={cn(
              "focus-ring inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg px-3 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-60",
              i === 0
                ? "bg-primary text-primary-foreground hover:bg-primary/90"
                : "border border-border bg-background text-foreground hover:bg-muted",
            )}
          >
            {sending === opt.value ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : null}
            <span className="truncate">{opt.label}</span>
          </button>
        ))}
        {denyOptions.map((opt) => (
          <button
            key={opt.value}
            type="button"
            disabled={Boolean(sending) || !conversationId}
            onClick={() => void choose(opt.value)}
            className="focus-ring ml-auto inline-flex h-8 items-center gap-1.5 rounded-lg px-3 font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-60"
          >
            {sending === opt.value ? <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden /> : null}
            <span className="truncate">{opt.label}</span>
          </button>
        ))}
      </div>

      <p className="border-t border-amber-500/20 px-3 py-2 text-[0.92em] leading-snug text-muted-foreground">
        {error ? (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        ) : (
          t(permission ? "desktop.permissions.card.hint" : "chat.elicitation.batch_hint")
        )}
      </p>
    </div>
  );
}
