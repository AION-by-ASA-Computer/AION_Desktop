/**
 * aion-ask: the `ask_user` tool, with which the agent asks the user questions in chat.
 *
 * Role: instead of ending its answer with "I need more information", the agent calls this tool; the chat
 * shows a card with the options and a text box, and the SAME run continues with the answer. pi has no
 * built-in tool for this: its `question.ts` / `questionnaire.ts` examples (whose argument shape inspired
 * this one) need a terminal and refuse RPC mode, the one the app uses.
 *
 * How: one `ctx.ui.input` whose title is `aion-question:<JSON>` (`aion-ask-utils.ts`). pi forwards it as an
 * `extension_ui_request`; `ui/src/data/adapters/pi/translate.ts` turns it into the card
 * (`QuestionCard.tsx`), whose reply is the JSON value of the dialog. pi ends the wait after
 * `ASK_TIMEOUT_MS`; the agent then goes on with an assumption.
 *
 * Special cases:
 * - App hidden in the tray: nothing is shown either. The shell is asked at every call (`PRESENCE_EVENT`,
 *   answered by `aion-permissions`), because the user may close or reopen the window in the middle of a
 *   run. The agent decides, and lists its choices in the final answer.
 * - Plan Mode: nothing is shown during the run. `aion-plan` takes the questions (event `ASK_EVENT`) and
 *   publishes them with the plan; the UI asks them before the plan can be approved.
 * - Automations (`AION_UNATTENDED=1`, set by `pi.rs`): nobody can answer, so the tool is not registered
 *   at all and the system prompt tells the agent to decide by itself.
 *
 * It only talks to the user, so it is in the permission gate's `ALWAYS_ALLOWED` and in `PI_TOOLS`
 * (`src-tauri/src/pi.rs`). Loaded with `--extension`.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
	ASK_EVENT,
	ASK_SOFT_LIMIT,
	ASK_TIMEOUT_MS,
	ASK_TOOL,
	decodeReply,
	encodeRequest,
	normalizeQuestions,
	PRESENCE_EVENT,
	resultText,
	type AskEvent,
	type PresenceEvent,
} from "./aion-ask-utils.ts";

/** System prompt section of a run nobody attends (rendered as `<unattended_run>`). */
const UNATTENDED_SECTION = "unattended_run";

export default function aionAskExtension(pi: ExtensionAPI): void {
	if (process.env.AION_UNATTENDED === "1") {
		pi.on("before_agent_start", (event) => {
			event.systemPromptOptions.sections[UNATTENDED_SECTION] =
				"This is an automation run: nobody is present and nobody can answer. Never ask questions or wait for a confirmation. " +
				"When something is unclear, choose the most reasonable option, complete the task and state your assumptions in the final answer.";
		});
		return;
	}

	/** Whether the app is hidden in the tray. Without an answer the user counts as present: they are asked. */
	async function userAway(ctx: unknown): Promise<boolean> {
		const event: PresenceEvent = { ctx };
		pi.events.emit(PRESENCE_EVENT, event);
		try {
			return (await event.away) === true;
		} catch {
			return false;
		}
	}

	/** Questions asked since the user's last message, for the soft limit. */
	let asked = 0;
	pi.on("before_agent_start", (event) => {
		if (event.messageType === "user") asked = 0;
	});

	pi.registerTool({
		name: ASK_TOOL,
		label: "Ask the user",
		description:
			"Ask the user one or more questions and wait for the answers. The chat shows each question with its options and always a free-text box, so never add an \"Other\" option. " +
			"Use it when a missing piece of information or a preference would change the result and you cannot find it in the conversation, the files or with your tools.",
		promptSnippet: "Ask the user questions with ready-made options when information is missing",
		promptGuidelines: [
			`When you need information or a choice from the user to do the task well, call ${ASK_TOOL} instead of ending your reply with questions.`,
			`Use ${ASK_TOOL} only for what changes the result and you cannot find out yourself; for minor details decide and say so. Put all related questions in one ${ASK_TOOL} call and stay within ${ASK_SOFT_LIMIT} questions per user request.`,
			`Write the questions and options of ${ASK_TOOL} in the user's language.`,
		],
		parameters: Type.Object({
			questions: Type.Array(
				Type.Object({
					question: Type.String({ description: "The full question, clear on its own" }),
					options: Type.Optional(
						Type.Array(
							Type.Object({
								label: Type.String({ description: "Short text of the choice" }),
								description: Type.Optional(Type.String({ description: "What the choice means or implies" })),
							}),
							{ description: "2-4 distinct choices, the recommended one first; omit for a purely open question" },
						),
					),
					multiSelect: Type.Optional(Type.Boolean({ description: "True when several choices can be combined" })),
				}),
				{ description: `The questions, usually 1-${ASK_SOFT_LIMIT}` },
			),
		}),
		// Two cards at once would compete for the user, and the counter is shared.
		executionMode: "sequential",
		async execute(_toolCallId, params, signal, _onUpdate, ctx) {
			const parsed = normalizeQuestions(params.questions);
			if (!parsed.ok) {
				return { content: [{ type: "text", text: parsed.error }], details: {}, isError: true };
			}
			const { questions } = parsed;

			// Plan Mode: `aion-plan` answers this event synchronously and keeps the questions for later.
			const event: AskEvent = { questions, taken: false };
			pi.events.emit(ASK_EVENT, event);
			if (event.taken) {
				return {
					content: [
						{
							type: "text",
							text: "Recorded. The user will answer after reading the plan, before approving it. Do not wait and do not repeat the questions in your reply: write the complete plan now, based on the most reasonable assumptions.",
						},
					],
					details: {},
				};
			}

			// Not counted as asked: the user saw nothing.
			if (await userAway(ctx)) {
				return {
					content: [{ type: "text", text: resultText(questions, { kind: "away" }, asked) }],
					details: { outcome: "away" },
				};
			}

			asked += questions.length;
			const raw = await ctx.ui.input(encodeRequest(questions), "", { timeout: ASK_TIMEOUT_MS, signal });
			// Stop pressed while the card was open: the run is ending, the model must not read "no answer".
			if (signal?.aborted) throw new Error("Interrupted by the user");
			const outcome = decodeReply(raw, questions);
			return { content: [{ type: "text", text: resultText(questions, outcome, asked) }], details: { outcome: outcome.kind } };
		},
	});
}
