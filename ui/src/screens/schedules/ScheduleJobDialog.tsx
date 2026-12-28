/**
 * Create / edit dialog of an automation: a live poster on the left, the form in three steps on the right.
 *
 * Role: "Task" (name, colour, prompt with "Improve with AI", agent), "Schedule" (`CronScheduleBuilder`, time zone) and "Rules"
 * (one chat or a new one per run, what a run may do alone). Creating walks through them, editing shows them as free tabs.
 * The poster follows the form: name, colour, clock and calendar change while the user edits. The three panels stay mounted, so the
 * schedule builder keeps its state when another step is shown.
 * Ported from AION_Agents (`components/schedules/ScheduleJobDialog.tsx`, see docs/ui-port-manifest.md) and redrawn after
 * the agent editor; it talks to the `schedules` port and errors of the shell are translated per code.
 *
 * `projectSlug` creates the automation inside that project (its runs become chats of the project, with its instructions
 * and documents); the project of an existing automation never changes, so it is only sent on create.
 * Used by `SchedulesPanel`, `AutomationGrid` and `AutomationsSection` (project panel).
 */
import { ArrowLeft, Bot, Check, Sparkles, Square } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { ComposerOptionRow } from "@/chat/components/ComposerOptionRow";
import { ProfileSelectorDropdown } from "@/chat/components/ProfileSelectorDropdown";
import { rememberDefaultAgent, resolveDefaultAgent } from "@/chat/lib/default-agent";
import { Select } from "@/components/ui/Select";
import { ColorField } from "@/components/poster/ColorPicker";
import { PosterDialog } from "@/components/poster/PosterDialog";
import { useData } from "@/data/data-context";
import type { AgentColor } from "@/data/profiles";
import { useInstructionsWriter, writerErrorText } from "@/screens/agents/useInstructionsWriter";
import type {
  Automation,
  AutomationPermissionMode,
  AutomationSessionMode,
} from "@/data/schedules";
import type { AgentProfile } from "@/domain/entities";
import { useT } from "@/i18n/use-t";
import { colorFor, colorOf } from "@/screens/agents/agent-look";
import { isValidCronShape } from "@/lib/cron/schedule-builder";
import { CronScheduleBuilder } from "./CronScheduleBuilder";
import { ScheduleArt } from "./ScheduleArt";
import { automationErrorKey, describeCronHuman, type AutomationSeed } from "./schedules-logic";

/** Steps of the form, in order. */
const STEPS = ["task", "when", "rules"] as const;
type Step = (typeof STEPS)[number];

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

/** A group of choices with its heading and hint (`role="group"`, so the choices are announced under it). */
function Choices({ label, hint, children }: { label: string; hint: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="ag-f">
      <b id={id}>{label}</b>
      <small>{hint}</small>
      <div className="space-y-2">{children}</div>
    </div>
  );
}

/**
 * @param mode `create` opens an empty form, `edit` is filled from `job`
 * @param seed what a new automation starts with (example chosen at first run)
 * @param projectSlug project of a new automation (project tab); omitted = personal automation
 * @param projectName display name of that project, for the subtitle
 * @param onClose closes the dialog (also after a successful save, so the caller reloads there)
 */
export function ScheduleJobDialog({
  mode,
  job,
  seed,
  projectSlug,
  projectName,
  onClose,
}: {
  mode: "create" | "edit";
  job: Automation | null;
  seed?: AutomationSeed;
  projectSlug?: string;
  projectName?: string;
  onClose: () => void;
}) {
  const t = useT();
  const { profiles, schedules } = useData();
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [defaultSlug, setDefaultSlug] = useState("");
  // What the form starts with, also the reference for "unsaved changes".
  const [start] = useState(() => ({
    name: job?.name ?? seed?.name ?? "",
    cron: job?.cron_expression ?? seed?.cron ?? "0 9 * * *",
    prompt: job?.prompt ?? seed?.prompt ?? "",
    profile: job?.profile_slug ?? "",
    sessionMode: job?.session_mode ?? ("fixed" as AutomationSessionMode),
    permission: job?.permission_mode ?? ("auto" as AutomationPermissionMode),
    timezone: job?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone ?? "Europe/Rome",
    // An older automation starts from the colour it is drawn with, so saving it under a new name does not change it.
    color: job ? colorOf(job.color, job.name) : null,
  }));
  const [name, setName] = useState(start.name);
  /** Null until the user picks one for a new automation: meanwhile the colour follows the name. */
  const [color, setColor] = useState<AgentColor | null>(start.color);
  const shownColor = color ?? colorFor(name);
  const [cron, setCron] = useState(start.cron);
  const [prompt, setPrompt] = useState(start.prompt);
  const [profile, setProfile] = useState(start.profile);
  const [sessionMode, setSessionMode] = useState(start.sessionMode);
  const [permission, setPermission] = useState(start.permission);
  const [timezone, setTimezone] = useState(start.timezone);
  const [step, setStep] = useState<Step>("task");
  /** Furthest step reached while creating: later ones stay disabled until the user gets there. */
  const [reached, setReached] = useState(0);
  // "Improve with AI" for the prompt: same writer as the agent editor, in its automation flavour.
  const writer = useInstructionsWriter(true, setPrompt, "automation");
  const writing = writer.state.phase === "writing";
  // While the model writes, show what arrived (the draft stays visible until the first word).
  const shownPrompt = writer.state.phase === "writing" && writer.state.text ? writer.state.text : prompt;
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

  // The agent of a new automation is filled in by the load above: that alone is not a change of the user.
  const dirty =
    name !== start.name ||
    color !== start.color ||
    cron !== start.cron ||
    prompt !== start.prompt ||
    writing ||
    (start.profile !== "" && profile !== start.profile) ||
    sessionMode !== start.sessionMode ||
    permission !== start.permission ||
    timezone !== start.timezone;

  /** First step that cannot be saved yet, with what is missing. */
  function problem(): { step: Step; message: string } | null {
    if (!name.trim() || !prompt.trim()) return { step: "task", message: t("schedulesPage.form_required") };
    if (!isValidCronShape(cron)) return { step: "when", message: t("schedulesPage.cron.invalid") };
    return null;
  }

  /** Shows `next`; going forward from a step that is not complete explains what is missing instead. */
  function goTo(next: Step) {
    const wrong = problem();
    if (wrong && STEPS.indexOf(next) > STEPS.indexOf(wrong.step)) {
      setStep(wrong.step);
      setError(wrong.message);
      return;
    }
    setError(null);
    setStep(next);
    setReached((r) => Math.max(r, STEPS.indexOf(next)));
  }

  async function save() {
    // Saving now would store the old prompt while the new one is about to appear.
    if (saving || writing) return;
    const wrong = problem();
    if (wrong) {
      setStep(wrong.step);
      setError(wrong.message);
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
        color: shownColor,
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

  const index = STEPS.indexOf(step);
  const creating = mode === "create";
  const agentName = agents.find((a) => a.slug === profile)?.name;

  return (
    <PosterDialog
      label={creating ? t("schedulesPage.create_title") : t("schedulesPage.edit_title")}
      color={shownColor}
      dirty={dirty}
      busy={saving}
      onClose={onClose}
      // Enter in a field moves on while creating and saves while editing, like the main button.
      onSubmit={() => (creating && index < STEPS.length - 1 ? goTo(STEPS[index + 1]) : void save())}
      poster={
        <>
          <ScheduleArt cron={cron} />
          <h2>{name.trim() || t("schedulesPage.new")}</h2>
          <p>{isValidCronShape(cron) ? describeCronHuman(cron, t) : t("schedulesPage.cron.invalid")}</p>
          <div className="po-meta">
            {agentName ? (
              <span>
                <Bot aria-hidden />
                <span>{agentName}</span>
              </span>
            ) : null}
            {projectName ? (
              <span>
                <span>{projectName}</span>
              </span>
            ) : null}
          </div>
        </>
      }
      bar={
        <ol aria-label={t("desktop.agents.stepsLabel")}>
          {STEPS.map((s, i) => (
            <li key={s}>
              <button type="button" aria-current={step === s ? "step" : undefined} disabled={creating && i > reached} onClick={() => goTo(s)}>
                {creating && i < index ? <Check aria-hidden /> : null}
                {t(`desktop.schedules.step_${s}`)}
              </button>
            </li>
          ))}
        </ol>
      }
      footer={
        <>
          {error ? (
            <p role="alert" style={{ color: "hsl(var(--dt))" }}>
              {error}
            </p>
          ) : writing && step !== "task" ? (
            // On the other steps nothing else tells why saving is off.
            <p>{t("desktop.agents.improving")}</p>
          ) : null}
          {creating && index > 0 ? (
            <button type="button" className="ag-btn q" onClick={() => goTo(STEPS[index - 1])}>
              <ArrowLeft aria-hidden />
              {t("desktop.agents.back")}
            </button>
          ) : null}
          {creating && index < STEPS.length - 1 ? (
            <button type="submit" className="ag-btn pri">
              {t("desktop.agents.next")}
            </button>
          ) : (
            <button type="submit" className="ag-btn pri" disabled={saving || writing || (!creating && !dirty)}>
              {saving ? t("schedulesPage.saving") : creating ? t("schedulesPage.create") : t("schedulesPage.save")}
            </button>
          )}
        </>
      }
    >
      {/* Task: what to do and who does it. */}
      <div hidden={step !== "task"}>
        <label className="ag-f">
          <b>{t("schedulesPage.field_name")}</b>
          <input id="schedule-name" className="ag-in" value={name} maxLength={120} autoFocus onChange={(e) => setName(e.target.value)} placeholder={t("schedulesPage.name_placeholder")} />
        </label>
        <ColorField value={shownColor} onChange={setColor} />
        <div className="ag-f">
          <label htmlFor="schedule-prompt" className="ag-lb">
            {t("schedulesPage.field_prompt")}
          </label>
          <textarea
            id="schedule-prompt"
            className="ag-in"
            value={shownPrompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              // Typing makes "Improved. Undo" and a past error out of date.
              if (writer.state.phase !== "idle") writer.reset();
            }}
            readOnly={writing}
            aria-busy={writing}
            rows={8}
            placeholder={t("schedulesPage.prompt_placeholder")}
          />
          <div className="ag-wri" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="ag-btn"
              disabled={!writing && (!writer.model || prompt.trim() === "")}
              title={!writing && writer.model ? t("desktop.agents.improveWith", { model: writer.model.display_name }) : undefined}
              onClick={(e) => {
                // The second click of a double click would stop the writing the first one started.
                if (e.detail > 1) return;
                if (writing) writer.stop();
                else void writer.improve({ name, description: "", instructions: prompt });
              }}
            >
              {writing ? <Square aria-hidden /> : <Sparkles aria-hidden />}
              {writing ? t("desktop.agents.improveStop") : t("desktop.agents.improve")}
            </button>
            {/* Always mounted: screen readers only announce changes of a live region that was already there. */}
            <div role="status">
              {writing ? t("desktop.agents.improving") : null}
              {writer.state.phase === "done" ? (
                <>
                  {t("schedulesPage.prompt_improved")}
                  <button type="button" className="ag-lnk" onClick={() => writer.undo()}>
                    {t("desktop.agents.improveUndo")}
                  </button>
                </>
              ) : null}
              {writer.state.phase === "failed" ? <span style={{ color: "hsl(var(--dt))" }}>{writerErrorText(writer.state.error, t)}</span> : null}
              {writer.state.phase === "idle" && writer.model === null ? t("desktop.agents.improveNoModel") : null}
            </div>
          </div>
        </div>
        {/* Without the list of agents the choice stays hidden; the shell still validates the agent on save. */}
        {agents.length > 0 && profile ? (
          <div className="ag-f" style={{ display: "flex", alignItems: "center", gap: 16 }}>
            <div style={{ flex: 1 }}>
              <b className="ag-lb">{t("schedulesPage.field_profile")}</b>
              <small className="ag-hint" style={{ margin: 0 }}>
                {t("schedulesPage.agent_hint")}
              </small>
            </div>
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
      </div>

      {/* Schedule: the time zone is rarely changed, so it lives in the builder's "Advanced" tab. */}
      <div hidden={step !== "when"}>
        <CronScheduleBuilder
          initialValue={start.cron}
          onChange={setCron}
          timezone={timezone}
          advancedExtra={
            <div>
              <span className="mb-1 block text-sm font-medium text-foreground">{t("schedulesPage.field_timezone")}</span>
              <Select
                value={timezone}
                onChange={setTimezone}
                options={tzItems}
                ariaLabel={t("schedulesPage.field_timezone")}
                className="w-full max-w-none border-border/80 dark:border-white/15 bg-background dark:bg-zinc-800/70"
              />
            </div>
          }
        />
      </div>

      {/* Rules: where the answers go and what an unattended run may do. */}
      <div hidden={step !== "rules"}>
        <Choices label={t("schedulesPage.session_legend")} hint={t("schedulesPage.session_hint")}>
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
        </Choices>
        <Choices label={t("schedulesPage.field_permission")} hint={t("schedulesPage.permission_hint")}>
          {PERMISSION_MODES.map((m) => (
            <ComposerOptionRow
              key={m}
              label={t(`schedulesPage.perm.${m}`)}
              description={t(`schedulesPage.perm_desc.${m}`)}
              selected={permission === m}
              onClick={() => setPermission(m)}
            />
          ))}
        </Choices>
      </div>
    </PosterDialog>
  );
}
