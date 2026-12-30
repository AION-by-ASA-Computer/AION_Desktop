/**
 * aion-context: tells the UI how full the model's context is and what fills it.
 *
 * Role: feeds the context meter next to the composer's send button. pi's `get_session_stats` gives only
 * a total; the split needs the prompt sections, the tool declarations and the messages as they are sent,
 * which only an extension sees. The numbers travel as a widget, like the plan of `aion-plan`:
 * `ctx.ui.setWidget("aion-context", [JSON.stringify(payload)])`, with the payload described by
 * `ContextPayload` in `aion-context-utils.ts`. It holds names and counts, never text of the chat.
 *
 * Published before every model call, after every answer (tool results included) and after a compaction,
 * so the meter follows a long run step by step. It only observes: it changes nothing pi sends.
 *
 * Loaded by the shell with `--extension` (`rpc_command` in `src-tauri/src/pi.rs`).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { CONTEXT_WIDGET, describeContext, type ContextMessage } from "./aion-context-utils.ts";

export default function aionContext(pi: ExtensionAPI) {
	// Automations run with no window open: nobody would see the meter.
	if (process.env.AION_UNATTENDED === "1") return;

	/** Messages of the last request: `turn_end` carries only the new ones. */
	let sent: ContextMessage[] = [];
	/** Last record published: the end of a step and the start of the next one often say the same. */
	let last = "";

	/** Sends the numbers to the UI. `ctx` is loosely typed: its type differs per event and two members are used. */
	const publish = (ctx: any, messages: ContextMessage[]) => {
		try {
			const usage = ctx.getContextUsage();
			const window = usage?.contextWindow ?? ctx.model?.contextWindow;
			// Without a declared window there is nothing to compare the total with.
			if (!window) return;
			const payload = JSON.stringify(describeContext(messages, usage?.tokens ?? null, window));
			if (payload === last) return;
			last = payload;
			ctx.ui.setWidget(CONTEXT_WIDGET, [payload]);
		} catch (e) {
			// A meter must never break an answer.
			console.error(`[aion-context] not published: ${e}`);
		}
	};

	// `context_with_system` rather than `context`: the latter leaves out the prompt and the tools.
	pi.on("context_with_system", (event, ctx) => {
		sent = event.messages as ContextMessage[];
		publish(ctx, sent);
	});

	// The UI starts every run with an empty reading, so its first record is never a repetition.
	pi.on("before_agent_start", () => {
		last = "";
	});

	pi.on("turn_end", (event, ctx) => {
		sent = [...sent, event.message as ContextMessage, ...(event.toolResults as ContextMessage[])];
		publish(ctx, sent);
	});

	// A compaction may be the last thing of a run: without this the meter would stay full until the next message.
	pi.on("session_compact", (_event, ctx) => {
		sent = ctx.sessionManager.buildSessionProjection().messages as ContextMessage[];
		publish(ctx, sent);
	});
}
