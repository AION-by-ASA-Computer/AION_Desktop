/**
 * Create / edit dialog of an automation, and its run history (`ScheduleJobRuns`).
 *
 * Ported from AION_Agents chat-ui (`components/schedules/ScheduleJobDialog.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Desktop changes: the dialog talks to the `schedules` port
 * instead of the HTTP client (no user id, token or feature gate); the agent menu is the desktop
 * `ProfileSelectorDropdown` fed by the `profiles` port (the star sets the default agent of new chats);
 * a permission-mode selector (Ask / Auto / Full) was added; the frame is the shared `ModalShell`;
 * errors of the shell are translated per code; and the history shows the trigger, the new
 * `skipped` / `needs_confirmation` statuses and refreshes itself on the port's events instead of polling.
 *
 * `projectSlug` creates the automation inside that project (its runs become chats of the project, with
 * its instructions, documents and memory); the project of an existing automation never changes, so it
 * is only sent on create. Used by `SchedulesPanel` (personal page) and `AutomationsSection` (project tab).
 */
import { useCallback, useEffect, useState } from "react";
import {
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Clock,
  MessageSquare,
  ShieldCheck,
  Sparkles,
} from "lucide-react";

import { ComposerOptionRow } from "@/chat/components/ComposerOptionRow";
import { ProfileSelectorDropdown } from "@/chat/components/ProfileSelectorDropdown";
import { rememberDefaultAgent, resolveDefaultAgent } from "@/chat/lib/default-agent";
import { Select } from "@/components/ui/Select";
import { ModalShell, primaryBtn, secondaryBtn } from "@/components/ui/ModalShell";
import { useData } from "@/data/data-context";
import type {
  Automation,
  AutomationPermissionMode,
  AutomationRun,
  AutomationSessionMode,
} from "@/data/schedules";
import type { AgentProfile } from "@/domain/entities";
import { useT } from "@/i18n/use-t";
import { cn } from "@/lib/cn";
import { isValidCronShape } from "@/lib/cron/schedule-builder";
import { Link } from "@/router";

import { CronScheduleBuilder } from "./CronScheduleBuilder";
import { automationErrorKey, runStatusKey } from "./schedules-logic";

/** Permission modes in the order they are offered; `auto` is the default (see the plan, section 4). */
const PERMISSION_MODES: AutomationPermissionMode[] = ["ask", "auto", "full"];

const COMMON_TIMEZONES = [
  "Europe/Rome",
  "Europe/London",
  "Europe/Berlin",
  "Europe/Paris",
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Asia/Tokyo",
];

const PROMPT_TEMPLATES = ["briefing", "inbox", "weekly", "research"] as const;

/**
 * Floating label input component with smooth transition animation.
 * When unfocused and empty, the label acts as a placeholder.
 * When focused or containing text, the label floats to the top border.
 */
function FloatingInput({
  id,
  label,
  value,
  onChange,
  required,
  placeholder,
  className,
  isTitle = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  required?: boolean;
  placeholder?: string;
  className?: string;
  isTitle?: boolean;
}) {
  const [isFocused, setIsFocused] = useState(false);
  const isFloating = isFocused || Boolean(value);

  return (
    <div className="relative">
      <input
        id={id}
        value={value}
        onChange={onChange}
        onFocus={() => setIsFocused(true)}
        onBlur={() => setIsFocused(false)}
        required={required}
        placeholder={isFloating ? placeholder : ""}
        className={cn(
          "peer w-full rounded-2xl border border-border/80 dark:border-white/15 bg-background dark:bg-black/50 transition-all duration-200 outline-none text-foreground hover:border-border dark:hover:border-white/25",
          isTitle
            ? "px-4 pt-6 pb-2.5 text-base sm:text-lg font-semibold tracking-tight"
            : "px-4 pt-5 pb-2 text-sm",
          isFocused ? "border-zinc-400 dark:border-zinc-500 ring-2 ring-zinc-400/20 dark:ring-zinc-400/20" : "",
          className,
        )}
      />
      <label
        htmlFor={id}
        className={cn(
          "pointer-events-none absolute left-4 transition-all duration-200 select-none",
          isFloating
            ? cn(
              "top-1.5 font-semibold uppercase tracking-wider",
              isTitle
                ? "text-[10px] text-muted-foreground peer-focus:text-foreground"
                : "text-[11px] text-foreground",
            )
            : cn(
              "font-medium text-muted-foreground",
              isTitle ? "top-4 text-base" : "top-3.5 text-sm",
            ),
        )}
      >
        {label}
        {required ? <span className="ml-1 text-destructive">*</span> : null}
      </label>
    </div>
  );
}

/**
 * @param mode `create` opens an empty form, `edit` is filled from `job`
 * @param initialName / initialPrompt seed of a new automation (template chosen in the empty state)
 * @param projectSlug project of a new automation (project tab); omitted = personal automation
 * @param projectName display name of that project, for the subtitle
 * @param onClose closes the dialog (also after a successful save, so the caller reloads there)
 */
export function ScheduleJobDialog({
  mode,
  job,
  initialName,
  initialPrompt,
  projectSlug,
  projectName,
  onClose,
}: {
  mode: "create" | "edit";
  job: Automation | null;
  initialName?: string;
  initialPrompt?: string;
  projectSlug?: string;
  projectName?: string;
  onClose: () => void;
}) {
  const t = useT();
  const { profiles, schedules } = useData();
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [defaultSlug, setDefaultSlug] = useState("");
  const [name, setName] = useState(job?.name ?? initialName ?? "");
  const [cron, setCron] = useState(job?.cron_expression ?? "0 9 * * *");
  const [prompt, setPrompt] = useState(job?.prompt ?? initialPrompt ?? "");
  const [profile, setProfile] = useState(job?.profile_slug ?? "");
  const [sessionMode, setSessionMode] = useState<AutomationSessionMode>(job?.session_mode ?? "fixed");
  const [permission, setPermission] = useState<AutomationPermissionMode>(job?.permission_mode ?? "auto");
  const [timezone, setTimezone] = useState(job?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "Europe/Rome");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the agents once; a new automation starts with the default agent of new chats.
  useEffect(() => {
    let cancelled = false;
    profiles
      .list()
      .then((list) => {
        if (cancelled) return;
        setAgents(list);
        const def = resolveDefaultAgent(list);
        setDefaultSlug(def);
        setProfile((current) => current || def);
      })
      .catch(() => {
        // Without the list the selector stays hidden; the shell still validates the agent on save.
      });
    return () => {
      cancelled = true;
    };
  }, [profiles]);

  // The zone of the machine may not be in the short list: offer it too.
  const tzItems = Array.from(new Set([timezone, ...COMMON_TIMEZONES])).map((tz) => ({ value: tz, label: tz }));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !prompt.trim()) {
      setError(t("schedulesPage.form_required"));
      return;
    }
    if (!isValidCronShape(cron)) {
      setError(t("schedulesPage.cron.invalid"));
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const fields = {
        name: name.trim(),
        cron_expression: cron,
        prompt: prompt.trim(),
        profile_slug: profile || "generic_assistant",
        session_mode: sessionMode,
        timezone,
        permission_mode: permission,
      };
      if (mode === "create") {
        await schedules.create({ ...fields, ...(projectSlug ? { project_slug: projectSlug } : {}) });
      } else if (job) {
        await schedules.update(job.id, fields);
      }
      onClose();
    } catch (err: unknown) {
      // A code of the shell gets its own sentence; anything else shows the raw message when there is one.
      const key = automationErrorKey(err);
      setError(key ? t(key) : err instanceof Error && err.message ? err.message : t("schedulesPage.save_error"));
    } finally {
      setSaving(false);
    }
  }

  return (
    <ModalShell
      wide
      icon={<CalendarClock className="h-5 w-5" aria-hidden />}
      title={mode === "create" ? t("schedulesPage.create_title") : t("schedulesPage.edit_title")}
      subtitle={
        projectName
          ? t("schedulesPage.dialog_subtitle_project", { name: projectName })
          : t("schedulesPage.dialog_subtitle")
      }
      closeLabel={t("schedulesPage.cancel")}
      onClose={onClose}
      footer={
        <>
          <button type="button" onClick={onClose} className={secondaryBtn}>
            {t("schedulesPage.cancel")}
          </button>
          <button type="submit" form="schedule-form" disabled={saving} className={primaryBtn}>
            {saving ? t("schedulesPage.saving") : mode === "create" ? t("schedulesPage.create") : t("schedulesPage.save")}
          </button>
        </>
      }
    >
      <form id="schedule-form" onSubmit={(e) => void save(e)} className="space-y-6">
        {/* 1. Name */}
        <div>
          <FloatingInput
            id="schedule-name"
            label={t("schedulesPage.field_name")}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("schedulesPage.name_placeholder")}
            isTitle
            required
          />
        </div>

            {/* 2. Schedule and frequency */}
            <div className="rounded-2xl border border-border/80 dark:border-white/10 bg-card/90 dark:bg-zinc-900/70 p-4 sm:p-5 space-y-4 shadow-xs">
              <div className="flex items-center gap-2 border-b border-border/60 dark:border-white/10 pb-2.5">
                <Clock className="h-4 w-4 text-muted-foreground dark:text-zinc-400" />
                <span className="text-xs font-semibold uppercase tracking-wide text-foreground">
                  {t("schedulesPage.schedule_label")}
                </span>
              </div>

              <div>
                <CronScheduleBuilder
                  key={job?.id ?? "new"}
                  initialValue={job?.cron_expression ?? cron}
                  onChange={setCron}
                  timezone={timezone}
                />
              </div>

              <div className="pt-2 border-t border-border/60 dark:border-white/10">
                <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                  {t("schedulesPage.field_timezone")}
                </label>
                <Select
                  value={timezone}
                  onChange={setTimezone}
                  options={tzItems}
                  ariaLabel={t("schedulesPage.field_timezone")}
                  className="w-full max-w-none border-border/80 dark:border-white/15 bg-background dark:bg-black/50"
                />
              </div>
            </div>

            {/* 3. Agent */}
            {agents.length > 0 && profile ? (
              <div>
                <ProfileSelectorDropdown
                  agents={agents}
                  value={profile}
                  defaultSlug={defaultSlug}
                  onChange={setProfile}
                  onSetDefault={(slug) => {
                    rememberDefaultAgent(slug);
                    setDefaultSlug(slug);
                    setProfile(slug);
                  }}
                />
              </div>
            ) : null}

            {/* Prompt (4. Prompt */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between pb-1">
                <div className="flex items-center gap-2">
                  <Sparkles className="h-4 w-4 text-amber-500 dark:text-amber-400" />
                  <span className="text-xs font-semibold uppercase tracking-wide text-foreground">
                    {t("schedulesPage.field_prompt")}
                  </span>
                </div>
                <span className="text-[11px] text-muted-foreground font-medium">
                  {t("schedulesPage.prompt_templates")}
                </span>
              </div>

              {/* Quick templates */}
              <div className="flex flex-wrap gap-1.5">
                {PROMPT_TEMPLATES.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setPrompt(t(`schedulesPage.templates.${key}.prompt`));
                      if (!name.trim()) setName(t(`schedulesPage.templates.${key}.name`));
                    }}
                    className="rounded-full border border-border/80 dark:border-white/10 bg-background/90 dark:bg-zinc-800/80 px-3 py-1 text-xs font-medium text-muted-foreground transition hover:border-foreground/30 hover:bg-muted dark:hover:bg-zinc-700/60 hover:text-foreground cursor-pointer shadow-2xs"
                  >
                    {t(`schedulesPage.templates.${key}.name`)}
                  </button>
                ))}
              </div>

              <textarea
                id="schedule-prompt"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                required
                rows={4}
                placeholder={t("schedulesPage.prompt_placeholder")}
                className="w-full rounded-2xl border border-border/80 dark:border-white/15 bg-background dark:bg-black/50 p-3.5 text-sm leading-relaxed text-foreground placeholder:text-muted-foreground/60 transition-all duration-200 outline-none resize-y hover:border-border dark:hover:border-white/25 focus:border-zinc-400 dark:focus:border-zinc-500 focus:ring-2 focus:ring-zinc-400/20 dark:focus:ring-zinc-400/20"
              />
            </div>

            {/* 4. Conversation */}
            <fieldset className="space-y-2 rounded-2xl border border-border/80 dark:border-white/10 bg-card/90 dark:bg-zinc-900/70 p-4 shadow-xs">
              <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <MessageSquare className="h-3.5 w-3.5 text-muted-foreground dark:text-zinc-400" />
                <span>{t("schedulesPage.session_legend")}</span>
              </legend>
              <ComposerOptionRow
                label={t("schedulesPage.session_fixed")}
                description={t("schedulesPage.session_fixed_desc")}
                selected={sessionMode === "fixed"}
                onClick={() => setSessionMode("fixed")}
              />
              <ComposerOptionRow
                label={t("schedulesPage.session_new")}
                description={t("schedulesPage.session_new_desc")}
                selected={sessionMode === "new"}
                onClick={() => setSessionMode("new")}
              />
            </fieldset>

            {/* 5. Permission mode: what an unattended run may do */}
            <fieldset className="space-y-2 rounded-2xl border border-border/80 dark:border-white/10 bg-card/90 dark:bg-zinc-900/70 p-4 shadow-xs">
              <legend className="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5 text-muted-foreground dark:text-zinc-400" aria-hidden />
                <span>{t("schedulesPage.field_permission")}</span>
              </legend>
              {PERMISSION_MODES.map((m) => (
                <ComposerOptionRow
                  key={m}
                  label={t(`schedulesPage.perm.${m}`)}
                  description={t(`schedulesPage.perm_desc.${m}`)}
                  selected={permission === m}
                  onClick={() => setPermission(m)}
                />
              ))}
            </fieldset>

            {error ? (
              <div role="alert" className="rounded-2xl border border-red-500/30 bg-red-500/10 px-4 py-3 text-xs font-semibold text-red-500">
                {error}
              </div>
            ) : null}
      </form>
    </ModalShell>
  );
}

/**
 * Run history of one automation. By default only the latest run is shown; a button expands up to the
 * last 8. Reloads when the shell reports a change (a run started, finished or was skipped), so no
 * polling is needed.
 *
 * @param automationId automation whose runs are listed
 * @param expanded / onToggleExpand optional external control of the expanded state (one card open at a time)
 */
export function ScheduleJobRuns({
  automationId,
  expanded: controlledExpanded,
  onToggleExpand,
}: {
  automationId: string;
  expanded?: boolean;
  onToggleExpand?: () => void;
}) {
  const t = useT();
  const { schedules } = useData();
  const [runs, setRuns] = useState<AutomationRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [localExpanded, setLocalExpanded] = useState(false);
  const isExpanded = controlledExpanded !== undefined ? controlledExpanded : localExpanded;
  const toggleExpanded = onToggleExpand ?? (() => setLocalExpanded((v) => !v));

  const loadRuns = useCallback(async () => {
    try {
      setRuns(await schedules.runs(automationId, 8));
    } catch {
      setRuns([]);
    } finally {
      setLoading(false);
    }
  }, [schedules, automationId]);

  // Initial load, then reload on every change announced by the shell.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
    void loadRuns();
    return schedules.subscribe(() => void loadRuns());
  }, [schedules, loadRuns]);

  function renderRunItem(run: AutomationRun) {
    const when = run.started_at ? new Date(run.started_at).toLocaleString() : "";
    const statusClass =
      run.status === "success"
        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
        : run.status === "error"
          ? "bg-destructive/15 text-destructive"
          : run.status === "running" || run.status === "needs_confirmation"
            ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
            : "bg-muted text-muted-foreground";
    // Explanation of the statuses that are not self-evident.
    const note =
      run.status === "skipped"
        ? t("schedulesPage.run_skipped_note")
        : run.status === "needs_confirmation"
          ? t("schedulesPage.run_needs_confirmation_note")
          : null;

    return (
      <div
        key={run.id}
        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/50 bg-card p-2.5 text-xs shadow-2xs"
      >
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={cn("px-2 py-0.5 rounded-full text-[10px] font-bold uppercase", statusClass)}>
              {t(runStatusKey(run.status))}
            </span>
            <span className="text-muted-foreground text-[11px]">{when}</span>
            <span className="text-muted-foreground/70 text-[11px]">· {t(`schedulesPage.run_trigger.${run.trigger}`)}</span>
          </div>
          {note ? <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">{note}</p> : null}
          {run.error_message ? (
            <p className="mt-1 line-clamp-2 text-[11px] text-destructive leading-relaxed">{run.error_message}</p>
          ) : null}
          {run.assistant_preview && !run.error_message ? (
            <p className="mt-1 line-clamp-1 text-[11px] text-muted-foreground leading-relaxed">{run.assistant_preview}</p>
          ) : null}
        </div>
        {run.conversation_id ? (
          <Link
            href={`/c/${run.conversation_id}`}
            className="shrink-0 rounded-lg border border-border/80 dark:border-white/10 bg-background dark:bg-zinc-800/80 px-2.5 py-1 text-[11px] font-semibold text-foreground dark:text-zinc-200 hover:text-sky-600 dark:hover:text-sky-400 hover:border-sky-500/30 transition shadow-2xs"
          >
            {t("schedulesPage.open_run_chat")}
          </Link>
        ) : null}
      </div>
    );
  }

  return (
    <div className="border-t border-border/50 bg-muted/20 px-4 py-3 sm:px-5">
      <div className="flex items-center justify-between gap-2 mb-2">
        <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
          {t("schedulesPage.recent_runs")}
        </p>
        {runs.length > 1 && (
          <button
            type="button"
            onClick={toggleExpanded}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-600 dark:text-sky-400 hover:underline cursor-pointer"
          >
            {isExpanded ? (
              <>
                <ChevronUp className="h-3 w-3" aria-hidden />
                <span>{t("schedulesPage.runs_show_less")}</span>
              </>
            ) : (
              <>
                <ChevronDown className="h-3 w-3" aria-hidden />
                <span>{t("schedulesPage.runs_show_more")}</span>
              </>
            )}
          </button>
        )}
      </div>

      {loading ? (
        <p className="text-xs text-muted-foreground">{t("schedulesPage.runs_loading")}</p>
      ) : runs.length === 0 ? (
        <p className="text-xs text-muted-foreground italic">{t("schedulesPage.runs_empty")}</p>
      ) : (
        <div className="space-y-1.5">
          {/* The latest run is always visible */}
          {renderRunItem(runs[0])}
          {isExpanded && runs.length > 1 && (
            <div className="space-y-1.5 pt-1 animate-in fade-in duration-200">{runs.slice(1, 8).map(renderRunItem)}</div>
          )}
        </div>
      )}
    </div>
  );
}
