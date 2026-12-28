/**
 * aion-plan: Plan Mode for AION Desktop, as a pi extension.
 *
 * Role: the user picks "Piano" in the composer; the agent explores read-only and proposes a
 * numbered plan; the UI shows it in a dock tab where it can be edited; "Esegui" then runs it with
 * step progress. All the domain logic is in `aion-plan-utils.ts` (unit-tested); this file only
 * wires it to pi events. Loaded by the Rust shell with `--extension` (before `aion-permissions`,
 * so a call blocked by plan mode never opens a permission card).
 *
 * Attribution: derived from pi's official example `examples/extensions/plan-mode/index.ts`
 * (MIT, Copyright the @earendil-works/pi-coding-agent authors). Unlike the example it has no
 * shortcut, no `--plan` flag and no `ctx.ui.select` / `editor` (the desktop UI expires cards at
 * `agent_settled` and cancels editors): approval comes from the UI through commands.
 *
 * ## Command `/aion-plan` (extension command: handled, starts no agent turn; all idempotent)
 *   /aion-plan mode normal|plan      set the mode (never toggles; the UI sends it every turn).
 *                                    Ignored while a plan is executing.
 *   /aion-plan update <json>         user's manual edits of the draft; revision++
 *   /aion-plan execute <json>        fix the approved steps and set mode=execute; revision++
 *   /aion-plan discard               clear the plan, mode=normal
 * `<json>` is a non-empty JSON array of `{"text": string, "completed"?: boolean}` (or plain
 * strings); steps are renumbered 1..n.
 *
 * ## Widget contract (v1): `ctx.ui.setWidget("aion-plan", [JSON.stringify(payload)])`
 *   payload = {
 *     v: 1,
 *     mode: "plan" | "execute" | "normal",   // "normal" only in the final `done` snapshot
 *     status: "review" | "executing" | "done",
 *     steps: { step: number, text: string, completed: boolean }[],
 *     revision: number,                      // bumped on every change of the plan
 *     markdown: string,                      // numbered list ("[x]"/"[ ]" once executing)
 *     questions?: UserQuestion[]             // only in "review": to be answered before approving
 *   }
 * `setWidget("aion-plan", undefined)` means "no plan to show". It is published on every change
 * and again on `session_start` (pi reloads extensions on every chat switch). A later step parses
 * it in `ui/src/data/adapters/pi/translate.ts`.
 *
 * ## Tool `plan_step_done({ step })`
 * Registered here (it needs the plan state this file owns). While executing, the agent calls it
 * after finishing each step; it marks the step, persists, republishes the widget (so the dock bar
 * advances live) and, on the last step, finishes the execution. Added after a real run where the
 * model never wrote `[DONE:n]` text tags. Those tags are still parsed as a silent fallback, as is
 * the "all steps complete" wrap-up phrase. The tool is in `PI_TOOLS` (`pi.rs`) and in the
 * permission gate's `ALWAYS_ALLOWED` (it only touches this extension's state).
 *
 * ## Questions (`ask_user`, registered by `aion-ask.ts`)
 * While planning, the questions do not interrupt the run: `aion-ask` offers them on pi's event bus, this
 * file keeps them in the state and publishes them with the plan. The UI asks them in a dialog before the
 * plan can be approved and sends the answers as a normal message in plan mode, so the agent revises the plan.
 *
 * Plan mode restricts tools in `tool_call`, NOT with `pi.setActiveTools`: that would drop the
 * `mcp__*` and `codemode` tools (see the `PI_TOOLS` comment in `src-tauri/src/pi.rs`).
 */

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { ASK_EVENT, ASK_TOOL, type AskEvent } from "./aion-ask-utils.ts";
import {
	allStepsComplete,
	applyPlanCommand,
	applyStepDone,
	buildPlanPayload,
	emptyPlanState,
	extractTodoItems,
	markCompletedSteps,
	parsePlanCommand,
	PLAN_EXPLORATION_BUDGET,
	PLAN_STEP_TOOL,
	planExplorationVerdict,
	planToolVerdict,
	stepReminder,
	stepsToMarkdown,
	type PlanState,
} from "./aion-plan-utils.ts";

/** Widget key the UI listens to. */
const WIDGET_KEY = "aion-plan";
/** Custom session entry holding the persisted {@link PlanState}. */
const STATE_ENTRY = "aion-plan";
/** Custom session entry marking where the current execution started (bounds the resume rescan). */
const EXECUTE_ENTRY = "aion-plan-execute";

function isAssistantMessage(m: AgentMessage): m is AssistantMessage {
	return m.role === "assistant" && Array.isArray(m.content);
}

/**
 * Text of an assistant message. Includes thinking blocks: with reasoning-heavy models the
 * `[DONE:n]` tags and plan drafts often land in thinking rather than in the visible text.
 */
function getTextContent(message: AssistantMessage): string {
	return message.content
		.map((block) => {
			if (block.type === "text") return block.text;
			if (block.type === "thinking") return (block as { thinking?: string }).thinking ?? "";
			return "";
		})
		.join("\n");
}

export default function aionPlanExtension(pi: ExtensionAPI): void {
	let state: PlanState = emptyPlanState();
	/**
	 * Exploration calls (browser/MCP, bash) made in the current planning run; reset at every user
	 * prompt in `before_agent_start`. In memory only: an extension reload (chat switch) can only
	 * happen between runs, when the counter would be reset anyway.
	 */
	let explorationUsed = 0;

	/** Saves the state in the session so it survives extension reloads (chat switches). */
	function persist(): void {
		pi.appendEntry(STATE_ENTRY, state);
	}

	/** Fire-and-forget publication of the state to the desktop UI (clears the widget if empty). */
	function publish(ctx: ExtensionContext, forceDone = false): void {
		const payload = buildPlanPayload(state, forceDone);
		ctx.ui.setWidget(WIDGET_KEY, payload ? [JSON.stringify(payload)] : undefined);
	}

	/** Persist + publish, the common tail of every state change. */
	function commit(ctx: ExtensionContext, forceDone = false): void {
		persist();
		publish(ctx, forceDone);
	}

	// Step-completion tool. No `promptGuidelines`: they would enter the system prompt of every chat;
	// the usage instruction lives in the [EXECUTING PLAN] context instead.
	pi.registerTool({
		name: PLAN_STEP_TOOL,
		label: "Plan step done",
		description:
			"Mark a step of the approved plan as completed. Use it only while executing an approved plan, right after finishing a step.",
		parameters: Type.Object({
			step: Type.Integer({ minimum: 1, description: "Number of the completed step, as in the plan" }),
		}),
		async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
			const result = applyStepDone(state, params.step);
			const isError = result.outcome === "not_executing" || result.outcome === "out_of_range";
			if (result.outcome === "done" || result.outcome === "already" || result.outcome === "all_done") {
				state = result.state;
			}
			if (result.outcome === "done" || result.outcome === "already") commit(ctx);
			// Last step: publish the `done` snapshot and go back to normal (same path as the tag fallback).
			else if (result.outcome === "all_done") finishExecution(ctx);
			return { content: [{ type: "text", text: result.reply }], details: { outcome: result.outcome }, isError };
		},
	});

	pi.registerCommand("aion-plan", {
		description: "AION Plan Mode control: mode normal|plan | update <json> | execute <json> | discard",
		handler: async (args, ctx) => {
			const cmd = parsePlanCommand(args ?? "");
			if (cmd.kind === "error") {
				ctx.ui.notify(`aion-plan: ${cmd.message}`, "error");
				return;
			}
			const before = state;
			state = applyPlanCommand(state, cmd);
			if (cmd.kind === "execute") {
				// Marker used on resume to ignore [DONE:n] tags of earlier plans.
				pi.appendEntry(EXECUTE_ENTRY, { revision: state.revision });
			}
			// `mode` sent every turn with an unchanged value must not spam the session or the UI.
			if (state !== before) commit(ctx);
		},
	});

	// Questions asked while planning: keep them for the end. Must stay synchronous, `aion-ask` reads `taken`
	// right after emitting. Published by `agent_end` together with the plan.
	pi.events.on(ASK_EVENT, (data) => {
		if (state.mode !== "plan") return;
		const event = data as AskEvent;
		state = { ...state, questions: [...(state.questions ?? []), ...event.questions] };
		event.taken = true;
	});

	// Plan mode: block everything that could change the world (see planToolVerdict), then cap the
	// read-only exploration so the agent plans instead of doing the task (see PLAN_EXPLORATION_BUDGET).
	pi.on("tool_call", async (event) => {
		if (state.mode !== "plan") return;
		const toolName = String(event.toolName);
		const annotations = (pi.getAllTools() as any[]).find((t) => t.name === toolName)?.annotations;
		const verdict = planToolVerdict(toolName, event.input, annotations);
		if (verdict.block) return { block: true, reason: verdict.reason };
		const budget = planExplorationVerdict(toolName, explorationUsed);
		if (budget.block) return { block: true, reason: budget.reason };
		if (budget.counts) explorationUsed++;
	});

	// While executing, append a progress reminder to every other tool's result so the model keeps
	// reporting steps (see stepReminder for why a single up-front instruction is not enough).
	pi.on("tool_result", async (event) => {
		if (String(event.toolName) === PLAN_STEP_TOOL) return;
		const reminder = stepReminder(state);
		if (!reminder) return;
		return { content: [...event.content, { type: "text", text: reminder }] };
	});

	// Drop stale plan-mode context from the conversation once plan mode is off.
	pi.on("context", async (event) => {
		if (state.mode === "plan") return;
		return {
			messages: event.messages.filter((m) => {
				const msg = m as AgentMessage & { customType?: string };
				if (msg.customType === "aion-plan-context") return false;
				if (msg.role !== "user") return true;
				const content = msg.content;
				if (typeof content === "string") return !content.includes("[PLAN MODE ACTIVE]");
				if (Array.isArray(content)) {
					return !content.some((c) => c.type === "text" && (c as TextContent).text?.includes("[PLAN MODE ACTIVE]"));
				}
				return true;
			}),
		};
	});

	// Inject hidden plan/execution context before a user prompt. Runs started by custom messages
	// (e.g. background notifications) skip it: the previous context is still in the conversation.
	pi.on("before_agent_start", async (event, ctx) => {
		if (event.messageType !== "user") return;
		explorationUsed = 0; // new user prompt: new planning run, fresh exploration budget
		// This message answers the open questions or moves on; the agent asks again what it still needs.
		if (state.questions?.length) {
			state = { ...state, questions: [] };
			commit(ctx);
		}

		if (state.mode === "plan") {
			// The draft may include the user's manual edits, so "change step 3" in chat refers to them.
			const draft =
				state.steps.length > 0
					? `\n\nCurrent draft (it may contain the user's manual edits; revise it, do not start over unless asked):\n${stepsToMarkdown(state.steps, false)}\n`
					: "";
			return {
				message: {
					customType: "aion-plan-context",
					// The first real test showed a softer wording ("explore and propose") was read as
					// "do the task with read-only tools": the agent browsed a site end to end. So the
					// prompt forbids doing the task and states the exploration budget enforced in tool_call.
					content: `[PLAN MODE ACTIVE]
You are in plan mode. Your ONLY job in this turn is to write a plan for the user's request. The user will review and approve it before anything is executed.

Rules:
- Do NOT carry out the request: do not collect all the data, do not produce the final answer or results, do not create or edit files.
- Explore only as much as you need to write a concrete plan (for example a quick look at the structure of a website, a folder or a file), with at most a few read-only tool calls (hard limit: ${PLAN_EXPLORATION_BUDGET} browser/MCP/bash calls). If the request is already clear, do not explore at all.
- File editing and writing tools are disabled; bash is limited to read-only commands.
- If a doubt would change the plan, call ${ASK_TOOL} once with all your questions BEFORE writing the plan. It does not wait: the user answers after reading the plan. Then write the plan anyway, on the most reasonable assumptions. Never write questions in the reply.
- If the user's message answers earlier questions, update the plan accordingly and do not ask them again.

Then stop and answer with the plan as a numbered list under a "Plan:" header, one concrete step per line:

Plan:
1. First step description
2. Second step description
...
${draft}
Always output the complete plan, not only the changed steps.
Do NOT make changes: just describe what you would do.`,
					display: false,
				},
			};
		}

		if (state.mode === "execute" && state.steps.length > 0) {
			const remaining = state.steps
				.filter((t) => !t.completed)
				.map((t) => `${t.step}. ${t.text}`)
				.join("\n");
			return {
				message: {
					customType: "aion-plan-context",
					content: `[EXECUTING PLAN - Full tool access enabled]

Remaining steps:
${remaining}

Execute each step in order.
After finishing each step, call the \`${PLAN_STEP_TOOL}\` tool with that step's number, BEFORE starting the next step. Do not skip this call: it is how the user sees progress.`,
					display: false,
				},
			};
		}
	});

	/** Marks finished steps from `text`; returns true if everything is now completed. */
	function trackProgress(text: string): boolean {
		markCompletedSteps(text, state.steps);
		return state.steps.length > 0 && state.steps.every((t) => t.completed);
	}

	/** All steps done: publish the final snapshot, then go back to normal and forget the plan. */
	function finishExecution(ctx: ExtensionContext): void {
		const finished = state;
		publish(ctx, true); // `done` snapshot, built from the still-complete state
		state = { mode: "normal", steps: [], revision: finished.revision + 1 };
		persist(); // cleared, so a resume does not restore the old execution
	}

	// Progress after each turn while executing.
	pi.on("turn_end", async (event, ctx) => {
		if (state.mode !== "execute" || state.steps.length === 0) return;
		if (!isAssistantMessage(event.message)) return;
		if (trackProgress(getTextContent(event.message))) {
			finishExecution(ctx);
			return;
		}
		commit(ctx);
	});

	pi.on("agent_end", async (event, ctx) => {
		const lastAssistant = [...event.messages].reverse().find(isAssistantMessage);

		if (state.mode === "execute" && state.steps.length > 0) {
			// Fallback: the model wrapped up without [DONE:n] tags ("All steps complete").
			if (lastAssistant && allStepsComplete(getTextContent(lastAssistant))) {
				for (const t of state.steps) t.completed = true;
			}
			if (state.steps.every((t) => t.completed)) finishExecution(ctx);
			return;
		}

		if (state.mode !== "plan" || !lastAssistant) return;

		// Stopped by the user: do not follow up with a dialog about an unfinished plan.
		if (lastAssistant.stopReason === "aborted") {
			state = { ...state, questions: [] };
			return;
		}

		// New draft from the agent: replaces the previous one (the prompt asked for the full plan).
		const extracted = extractTodoItems(getTextContent(lastAssistant));
		if (extracted.length === 0) {
			// Questions but no plan: still publish them, or the user would see nothing to do.
			if (state.questions?.length) {
				state = { ...state, revision: state.revision + 1 };
				commit(ctx);
			}
			return;
		}
		state = { ...state, steps: extracted, revision: state.revision + 1 };
		commit(ctx);
	});

	// Restore state on session start/resume (pi reloads extensions on every chat switch).
	pi.on("session_start", async (_event, ctx) => {
		const entries = ctx.sessionManager.getEntries() as { type: string; customType?: string; data?: unknown }[];
		const saved = entries.filter((e) => e.type === "custom" && e.customType === STATE_ENTRY).pop();
		const data = saved?.data as Partial<PlanState> | undefined;
		if (data && (data.mode === "normal" || data.mode === "plan" || data.mode === "execute") && Array.isArray(data.steps)) {
			state = {
				mode: data.mode,
				steps: data.steps,
				revision: Number(data.revision) || 0,
				questions: Array.isArray(data.questions) ? data.questions : [],
			};
		}

		// Resuming an execution: rebuild completion from [DONE:n] tags after the last execute marker only.
		if (state.mode === "execute" && state.steps.length > 0) {
			let executeIndex = -1;
			for (let i = entries.length - 1; i >= 0; i--) {
				if (entries[i].customType === EXECUTE_ENTRY) {
					executeIndex = i;
					break;
				}
			}
			const texts: string[] = [];
			for (let i = executeIndex + 1; i < entries.length; i++) {
				const entry = entries[i] as { type: string; message?: AgentMessage };
				if (entry.type === "message" && entry.message && isAssistantMessage(entry.message)) {
					texts.push(getTextContent(entry.message));
				}
			}
			markCompletedSteps(texts.join("\n"), state.steps);
		}
		publish(ctx);
	});
}
