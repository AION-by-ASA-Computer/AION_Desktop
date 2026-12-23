/**
 * Pure logic for the `aion-plan` pi extension (Plan Mode of AION Desktop).
 *
 * Role: everything that does not need the pi runtime lives here so it can be unit-tested
 * (see `ui/src/pi-extensions/aion-plan-utils.test.ts`): bash allowlist, plan/step extraction,
 * `[DONE:n]` tracking, the `plan_step_done` tool core (`applyStepDone`), the `/aion-plan` command parser, the plan state reducer, the plan-mode
 * tool verdict and the JSON payload published to the desktop UI. `aion-plan.ts` is the only
 * consumer; it wires these functions to pi events.
 *
 * Attribution: the bash allowlist, step extraction and DONE-marker functions are copied from
 * pi's official example `examples/extensions/plan-mode/utils.ts`
 * (MIT, Copyright the @earendil-works/pi-coding-agent authors) and adapted.
 *
 * Must stay free of pi imports and of Node-only APIs.
 */

import { ASK_TOOL, type UserQuestion } from "./aion-ask-utils.ts";

// Destructive commands blocked in plan mode
const DESTRUCTIVE_PATTERNS = [
	/\brm\b/i,
	/\brmdir\b/i,
	/\bmv\b/i,
	/\bcp\b/i,
	/\bmkdir\b/i,
	/\btouch\b/i,
	/\bchmod\b/i,
	/\bchown\b/i,
	/\bchgrp\b/i,
	/\bln\b/i,
	/\btee\b/i,
	/\btruncate\b/i,
	/\bdd\b/i,
	/\bshred\b/i,
	/(^|[^<])>(?!>)/,
	/>>/,
	/\bnpm\s+(install|uninstall|update|ci|link|publish)/i,
	/\byarn\s+(add|remove|install|publish)/i,
	/\bpnpm\s+(add|remove|install|publish)/i,
	/\bpip\s+(install|uninstall)/i,
	/\bapt(-get)?\s+(install|remove|purge|update|upgrade)/i,
	/\bbrew\s+(install|uninstall|upgrade)/i,
	/\bgit\s+(add|commit|push|pull|merge|rebase|reset|checkout|branch\s+-[dD]|stash|cherry-pick|revert|tag|init|clone)/i,
	/\bsudo\b/i,
	/\bsu\b/i,
	/\bkill\b/i,
	/\bpkill\b/i,
	/\bkillall\b/i,
	/\breboot\b/i,
	/\bshutdown\b/i,
	/\bsystemctl\s+(start|stop|restart|enable|disable)/i,
	/\bservice\s+\S+\s+(start|stop|restart)/i,
	/\b(vim?|nano|emacs|code|subl)\b/i,
];

// Safe read-only commands allowed in plan mode
const SAFE_PATTERNS = [
	/^\s*cat\b/,
	/^\s*head\b/,
	/^\s*tail\b/,
	/^\s*less\b/,
	/^\s*more\b/,
	/^\s*grep\b/,
	/^\s*find\b/,
	/^\s*ls\b/,
	/^\s*pwd\b/,
	/^\s*echo\b/,
	/^\s*printf\b/,
	/^\s*wc\b/,
	/^\s*sort\b/,
	/^\s*uniq\b/,
	/^\s*diff\b/,
	/^\s*file\b/,
	/^\s*stat\b/,
	/^\s*du\b/,
	/^\s*df\b/,
	/^\s*tree\b/,
	/^\s*which\b/,
	/^\s*whereis\b/,
	/^\s*type\b/,
	/^\s*env\b/,
	/^\s*printenv\b/,
	/^\s*uname\b/,
	/^\s*whoami\b/,
	/^\s*id\b/,
	/^\s*date\b/,
	/^\s*cal\b/,
	/^\s*uptime\b/,
	/^\s*ps\b/,
	/^\s*top\b/,
	/^\s*htop\b/,
	/^\s*free\b/,
	/^\s*git\s+(status|log|diff|show|branch|remote|config\s+--get)/i,
	/^\s*git\s+ls-/i,
	/^\s*npm\s+(list|ls|view|info|search|outdated|audit)/i,
	/^\s*yarn\s+(list|info|why|audit)/i,
	/^\s*node\s+--version/i,
	/^\s*python\s+--version/i,
	/^\s*curl\s/i,
	/^\s*wget\s+-O\s*-/i,
	/^\s*jq\b/,
	/^\s*sed\s+-n/i,
	/^\s*awk\b/,
	/^\s*rg\b/,
	/^\s*fd\b/,
	/^\s*bat\b/,
	/^\s*eza\b/,
];

/** True when a bash command is on the read-only allowlist and matches no destructive pattern (used in plan mode). */
export function isSafeCommand(command: string): boolean {
	const isDestructive = DESTRUCTIVE_PATTERNS.some((p) => p.test(command));
	const isSafe = SAFE_PATTERNS.some((p) => p.test(command));
	return !isDestructive && isSafe;
}

export interface TodoItem {
	step: number;
	text: string;
	completed: boolean;
}

/** Strips markdown (bold, italic, code) from a step and capitalises it; keeps the full text. */
export function cleanStepText(text: string): string {
	let cleaned = text
		.replace(/\*{1,2}([^*]+)\*{1,2}/g, "$1") // Remove bold/italic
		.replace(/`([^`]+)`/g, "$1") // Remove code
		// AION: unlike the example we keep the leading verb ("Read the config"): steps are shown to the user as written.
		.replace(/\s+/g, " ")
		.trim();

	if (cleaned.length > 0) {
		cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
	}
	// Keep full text: the exec message and widget display need the whole step.
	// The widget truncates for display (see updateStatus in index.ts).
	return cleaned;
}

/** Extracts the numbered steps of the LAST "Plan:" section of an assistant message (empty if none). */
export function extractTodoItems(message: string): TodoItem[] {
	const items: TodoItem[] = [];
	// Take the LAST "Plan:" section: since getTextContent includes thinking blocks,
	// a draft in the reasoning block can precede the user-visible plan in the text
	// block — the text block comes last in content order.
	const headers = [...message.matchAll(/\*{0,2}Plan:\*{0,2}\s*\n/gi)];
	if (headers.length === 0) return items;
	const lastHeader = headers[headers.length - 1];
	const planSection = message.slice((lastHeader.index ?? 0) + lastHeader[0].length);
	// Full-line capture: step titles may contain bold/italic/backticks ("1. **Step** \`x\` …").
	// cleanStepText strips the markdown; / and - items are still skipped below.
	const numberedPattern = /^\s*(\d+)[.)]\s+(.+)$/gm;

	for (const match of planSection.matchAll(numberedPattern)) {
		const text = match[2]
			.trim()
			.replace(/\*{1,2}$/, "")
			.trim();
		if (text.length > 5 && !text.startsWith("/") && !text.startsWith("-")) {
			const cleaned = cleanStepText(text);
			if (cleaned.length > 3) {
				items.push({ step: items.length + 1, text: cleaned, completed: false });
			}
		}
	}
	return items;
}

/** Step numbers the model reported as finished (`[DONE:n]`, `Done: n`, `Step n done`). */
export function extractDoneSteps(message: string): number[] {
	const steps: number[] = [];
	// Canonical and bracket variants: [DONE:1], [DONE: 1], [DONE 1], [Done:1]
	for (const match of message.matchAll(/\[DONE\s*:?\s*(\d+)\]/gi)) {
		steps.push(Number(match[1]));
	}
	// "Done: 1" without brackets
	for (const match of message.matchAll(/\bDone\s*:\s*(\d+)\b/gi)) {
		steps.push(Number(match[1]));
	}
	// "Step 1 done", "Step 2 is complete", "Step 3 finished" — adjacency-anchored,
	// so "Step 9 is not done" / "Step 9 incomplete" never match.
	for (const match of message.matchAll(/\bStep\s*(\d+)\s+(?:is\s+)?(?:done|complete|completed|finished)\b/gi)) {
		steps.push(Number(match[1]));
	}
	return [...new Set(steps)];
}

/** Marks the reported steps as completed in place; returns how many were newly marked. */
export function markCompletedSteps(text: string, items: TodoItem[]): number {
	const doneSteps = extractDoneSteps(text);
	let marked = 0;
	for (const step of doneSteps) {
		const item = items.find((t) => t.step === step && !t.completed);
		if (item) {
			item.completed = true;
			marked++;
		}
	}
	return marked;
}

// Whole-plan completion phrasing, used as a fallback when the model summarizes
// without [DONE:n] tags. Only consulted on the run's final message (agent_end).
/** Fallback for models that wrap up without `[DONE:n]` tags ("all steps are complete"); consulted only on the final message. */
export function allStepsComplete(message: string): boolean {
	return (
		/(?:all|every)\s+steps?\s+(?:(?:are|is)\s+)?(?:done|complete|completed|finished)/i.test(message) ||
		/\b(?:the\s+)?plan\s+(?:is\s+)?(?:complete|completed|done)\b/i.test(message) ||
		// Italian wrap-ups (AION users write and read Italian). Anchored on the affirmative form:
		// "non ho completato tutti i passi" must NOT match, hence no bare "completato tutti i passi".
		/(?<!\bnon\s)\b(?:ho\s+(?:completato|eseguito|terminato)|abbiamo\s+(?:completato|eseguito))\s+tutti\s+i\s+passi\b/i.test(message) ||
		/\btutti\s+i\s+passi\s+(?:sono\s+stati\s+|sono\s+)?(?:completati|eseguiti|terminati)\b/i.test(message) ||
		/\bpiano\s+(?:è\s+|e'\s+)?(?:completato|eseguito|terminato)\b/i.test(message)
	);
}

// ---------------------------------------------------------------------------
// AION additions: plan state, command parsing, tool verdict, UI payload
// ---------------------------------------------------------------------------

/** Plan Mode phase of one pi session. */
export type PlanMode = "normal" | "plan" | "execute";

/** Per-session plan state; persisted with `pi.appendEntry("aion-plan", state)`. */
export interface PlanState {
	mode: PlanMode;
	steps: TodoItem[];
	/** Bumped on every change of the draft so the UI can detect conflicts with its local edits. */
	revision: number;
	/**
	 * Questions the agent asked while planning (`ask_user`): the user answers them after reading the plan
	 * and before approving it. Dropped at the next user message, which either answers them or moves on.
	 */
	questions?: UserQuestion[];
}

/** Fresh state: normal mode, no plan. */
export function emptyPlanState(): PlanState {
	return { mode: "normal", steps: [], revision: 0 };
}

/** Parsed `/aion-plan` invocation. */
export type PlanCommand =
	| { kind: "mode"; mode: "normal" | "plan" }
	| { kind: "update"; steps: TodoItem[] }
	| { kind: "execute"; steps: TodoItem[] }
	| { kind: "discard" }
	| { kind: "error"; message: string };

/**
 * Validates the JSON steps sent by the UI and renumbers them 1..n (the UI may have reordered,
 * added or deleted rows). Accepts `[{text, completed?}]` or plain strings; returns `undefined`
 * when the input is not a non-empty list of non-blank steps.
 */
export function parseSteps(json: string): TodoItem[] | undefined {
	let raw: unknown;
	try {
		raw = JSON.parse(json);
	} catch {
		return undefined;
	}
	if (!Array.isArray(raw) || raw.length === 0) return undefined;
	const steps: TodoItem[] = [];
	for (const entry of raw) {
		const text =
			typeof entry === "string" ? entry : entry && typeof (entry as { text?: unknown }).text === "string"
				? (entry as { text: string }).text
				: undefined;
		if (text === undefined || text.trim().length === 0) return undefined;
		const completed = typeof entry === "object" && (entry as { completed?: unknown }).completed === true;
		steps.push({ step: steps.length + 1, text: text.replace(/\s+/g, " ").trim(), completed });
	}
	return steps;
}

/**
 * Parses the argument string of `/aion-plan`:
 * `mode normal|plan` | `update <json>` | `execute <json>` | `discard`.
 */
export function parsePlanCommand(args: string): PlanCommand {
	const trimmed = args.trim();
	const space = trimmed.search(/\s/);
	const sub = (space === -1 ? trimmed : trimmed.slice(0, space)).toLowerCase();
	const rest = space === -1 ? "" : trimmed.slice(space + 1).trim();
	switch (sub) {
		case "mode":
			if (rest === "normal" || rest === "plan") return { kind: "mode", mode: rest };
			return { kind: "error", message: "usage: /aion-plan mode normal|plan" };
		case "update":
		case "execute": {
			const steps = parseSteps(rest);
			if (!steps) return { kind: "error", message: `usage: /aion-plan ${sub} <json array of steps>` };
			return { kind: sub, steps };
		}
		case "discard":
			return { kind: "discard" };
		default:
			return { kind: "error", message: "usage: /aion-plan mode|update|execute|discard" };
	}
}

/**
 * Applies a command to the state, returning a new state. Idempotent where the UI repeats
 * commands (`mode` is a setter, never a toggle).
 */
export function applyPlanCommand(state: PlanState, cmd: PlanCommand): PlanState {
	switch (cmd.kind) {
		case "mode":
			// Re-sending the current mode must not touch the draft. Leaving plan mode for normal
			// keeps the draft too: the user may switch the chip back to continue refining.
			// Never downgrade an execution in progress through the per-turn mode sync.
			if (state.mode === "execute" || state.mode === cmd.mode) return state;
			return { ...state, mode: cmd.mode };
		case "update":
			return { ...state, steps: cmd.steps, revision: state.revision + 1 };
		case "execute":
			return { mode: "execute", steps: cmd.steps.map((s) => ({ ...s, completed: false })), revision: state.revision + 1 };
		case "discard":
			return { mode: "normal", steps: [], revision: state.revision + 1 };
		default:
			return state;
	}
}

/** Name of the tool the agent calls to report a finished plan step (registered by `aion-plan.ts`). */
export const PLAN_STEP_TOOL = "plan_step_done";

/** Outcome of {@link applyStepDone}. */
export type StepDoneOutcome = "not_executing" | "out_of_range" | "already" | "done" | "all_done";

/**
 * Pure core of the `plan_step_done` tool: marks `step` (1-based) as completed without mutating
 * `state`. `reply` is the text returned to the model: errors say what is valid; `done` names the next
 * open step (and reminds earlier open ones without blocking, to stay tolerant of models that skip
 * around); `all_done` asks for a short final summary. Callers persist/publish on `done`/`already`
 * and finish the execution on `all_done`.
 */
export function applyStepDone(
	state: PlanState,
	step: number,
): { state: PlanState; outcome: StepDoneOutcome; reply: string } {
	if (state.mode !== "execute" || state.steps.length === 0) {
		return { state, outcome: "not_executing", reply: `${PLAN_STEP_TOOL} only works while an approved plan is being executed. No plan is running.` };
	}
	const target = state.steps.find((s) => s.step === step);
	if (!target) {
		const valid = state.steps.map((s) => s.step).join(", ");
		return { state, outcome: "out_of_range", reply: `Step ${step} does not exist. Valid step numbers: ${valid}.` };
	}
	if (target.completed) {
		return { state, outcome: "already", reply: `Step ${step} was already marked as done. Continue with the next open step.` };
	}
	const steps = state.steps.map((s) => (s.step === step ? { ...s, completed: true } : s));
	const next: PlanState = { ...state, steps };
	const open = steps.filter((s) => !s.completed);
	if (open.length === 0) {
		return { state: next, outcome: "all_done", reply: "All steps are done. Give the user a short final summary of what was done." };
	}
	const following = open.find((s) => s.step > step) ?? open[0]!;
	const earlier = open.filter((s) => s.step < step).map((s) => s.step);
	let reply = `Step ${step} marked as done. Next: step ${following.step} — ${following.text}`;
	if (earlier.length > 0) reply += `\nNote: earlier steps still open: ${earlier.join(", ")}.`;
	return { state: next, outcome: "done", reply };
}

/**
 * Reminder appended to every tool result while a plan executes. A real run (AION-Qwen4) ignored the
 * one-off instruction in the [EXECUTING PLAN] context and finished the whole plan without ever calling
 * `plan_step_done`; the instruction was far back in a long tool-call chain. Repeating it right next to
 * the latest tool output, with the lowest open step named, is the most reliable nudge. `undefined`
 * when nothing is executing or no step is open.
 */
export function stepReminder(state: PlanState): string | undefined {
	if (state.mode !== "execute") return undefined;
	const open = state.steps.filter((s) => !s.completed);
	if (open.length === 0) return undefined;
	const first = open[0]!;
	return `[PLAN] Steps done: ${state.steps.length - open.length}/${state.steps.length}. If you have finished step ${first.step} ("${first.text.slice(0, 80)}"), call ${PLAN_STEP_TOOL} with step=${first.step} NOW, before your next action.`;
}

/** Tools that are always read-only in pi, allowed in plan mode without an annotation. */
const PLAN_READONLY_BUILTINS = new Set(["read", "grep", "find", "ls"]);
/** Built-in tools that modify files; blocked in plan mode. */
const PLAN_BLOCKED_BUILTINS = new Set(["edit", "write"]);

/**
 * Decides whether a tool call is allowed while plan mode is active. We cannot restrict with
 * `pi.setActiveTools` (it would drop `mcp__*` / `codemode` tools), so the check is done per call.
 * `annotations` is the MCP-style annotation object of the tool, if any.
 */
export function planToolVerdict(
	toolName: string,
	input: unknown,
	annotations?: { readOnlyHint?: boolean } | null,
): { block: boolean; reason?: string } {
	if (PLAN_BLOCKED_BUILTINS.has(toolName)) {
		return { block: true, reason: `Plan mode: "${toolName}" is disabled while planning. Describe the change in the plan instead.` };
	}
	if (PLAN_READONLY_BUILTINS.has(toolName)) return { block: false };
	// Asking changes nothing: in plan mode the questions are kept and shown with the plan.
	if (toolName === ASK_TOOL) return { block: false };
	if (toolName === PLAN_STEP_TOOL) {
		// Explicit reason: the generic "not marked read-only" message would confuse the model.
		return { block: true, reason: `Plan mode: "${PLAN_STEP_TOOL}" can only be used while executing an approved plan, not while planning.` };
	}
	if (toolName === "bash") {
		const command = String((input as { command?: unknown } | null)?.command ?? "");
		if (isSafeCommand(command)) return { block: false };
		return { block: true, reason: `Plan mode: command blocked (not on the read-only allowlist).\nCommand: ${command}` };
	}
	if (annotations?.readOnlyHint === true) return { block: false };
	return { block: true, reason: `Plan mode: tool "${toolName}" is not marked read-only, so it is disabled while planning.` };
}

/**
 * Maximum number of "exploration" tool calls (see {@link countsAsExploration}) allowed in one
 * planning run. Plan mode allows only a brief read-only look around (user decision, 18/12): a
 * couple of pages or commands are enough to understand the structure of a site or a project and
 * write a concrete plan, but not enough to carry out the task itself (e.g. collecting every match
 * result of a tournament). Without a cap, read-only browser tools let the agent do the whole job
 * "while planning". Reset at every user prompt.
 */
export const PLAN_EXPLORATION_BUDGET = 6;

/**
 * Whether a tool call spends the exploration budget: MCP tools (browser, external services) and
 * bash. Local file reads (`read/grep/find/ls`) are cheap and are how the agent understands a
 * project, so they do not count.
 */
export function countsAsExploration(toolName: string): boolean {
	return toolName === "bash" || toolName.startsWith("mcp__");
}

/**
 * Budget check for a plan-mode tool call that {@link planToolVerdict} already allowed.
 * `used` is how many exploration calls this run has made so far. Returns whether to block and,
 * if not, whether the caller must count this call (`counts`).
 */
export function planExplorationVerdict(
	toolName: string,
	used: number,
	budget: number = PLAN_EXPLORATION_BUDGET,
): { block: boolean; counts: boolean; reason?: string } {
	if (!countsAsExploration(toolName)) return { block: false, counts: false };
	if (used >= budget) {
		return {
			block: true,
			counts: false,
			reason: 'Plan mode: exploration budget reached. Stop exploring and present the plan now under a "Plan:" header.',
		};
	}
	return { block: false, counts: true };
}

/** Phase shown by the UI: draft under review, running, or finished. */
export type PlanStatus = "review" | "executing" | "done";

/** JSON published in the `aion-plan` widget (contract v1, documented in `aion-plan.ts`). */
export interface PlanPayload {
	v: 1;
	mode: PlanMode;
	status: PlanStatus;
	steps: TodoItem[];
	revision: number;
	markdown: string;
	/** Questions to answer before approving; present only in `review` and never empty. */
	questions?: UserQuestion[];
}

/** Numbered markdown list of the steps (with checkboxes once executing), for text-only consumers. */
export function stepsToMarkdown(steps: TodoItem[], withChecks: boolean): string {
	return steps.map((s) => `${s.step}. ${withChecks ? (s.completed ? "[x] " : "[ ] ") : ""}${s.text}`).join("\n");
}

/**
 * Builds the payload for the UI, or `undefined` when there is nothing to show (the caller then
 * clears the widget). `forceDone` publishes the final `done` snapshot of a finished execution
 * (state is already back to normal at that point).
 */
export function buildPlanPayload(state: PlanState, forceDone = false): PlanPayload | undefined {
	const questions = state.mode === "plan" && !forceDone ? (state.questions ?? []) : [];
	// Questions without a plan are published too: the agent may be unable to plan before the answers.
	if (state.steps.length === 0 && questions.length === 0) return undefined;
	let status: PlanStatus;
	if (forceDone) status = "done";
	else if (state.mode === "execute") status = "executing";
	else if (state.mode === "plan") status = "review";
	else return undefined; // normal mode with a leftover draft: hidden until the user picks plan again
	return {
		v: 1,
		mode: state.mode,
		status,
		steps: state.steps,
		revision: state.revision,
		markdown: stepsToMarkdown(state.steps, status !== "review"),
		...(questions.length > 0 ? { questions } : {}),
	};
}
