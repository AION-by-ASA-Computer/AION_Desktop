/**
 * Pure logic for the `aion-ask` pi extension (the `ask_user` tool: questions to the user in chat).
 *
 * Role: everything that does not need the pi runtime lives here so it can be unit-tested
 * (`ui/src/pi-extensions/aion-ask-utils.test.ts`): validation of the model's questions, the encoding of
 * the request sent to the UI, the decoding of its answer and the text the model gets back.
 * `aion-ask.ts` is the consumer; `aion-plan*.ts` use the names and types (questions asked in Plan Mode).
 * The UI side of the contract is `ui/src/domain/questions.ts`.
 *
 * Must stay free of pi imports and of Node-only APIs.
 */

/** Name of the tool the agent calls. Also listed in `PI_TOOLS` (`pi.rs`) and in the permission gate. */
export const ASK_TOOL = "ask_user";

/** Title prefix of the `ctx.ui.input` request; the rest of the title is the JSON {@link QuestionRequest}. */
export const QUESTION_PREFIX = "aion-question:";

/** How long the agent waits for the user (300 s, project decision); then it goes on by itself. */
export const ASK_TIMEOUT_MS = 300_000;

/**
 * Questions per user request the agent should stay within. A SOFT limit by project decision: beyond it
 * the tool still works, but its result tells the agent to stop asking (see {@link softLimitNote}).
 */
export const ASK_SOFT_LIMIT = 4;

/** Event on pi's extension bus through which `aion-plan` can take the questions over (Plan Mode). */
export const ASK_EVENT = "aion-ask:questions";

/** Payload of {@link ASK_EVENT}. The listener sets `taken` synchronously when it keeps the questions. */
export interface AskEvent {
	questions: UserQuestion[];
	taken: boolean;
}

/**
 * Event through which `aion-ask` learns whether the user is away. `aion-permissions` answers it, because
 * it owns the private channel to the shell, the only one who knows what the window is doing.
 */
export const PRESENCE_EVENT = "aion-ask:presence";

/** Payload of {@link PRESENCE_EVENT}. The listener sets `away` synchronously; the promise may reject. */
export interface PresenceEvent {
	/** pi's context of the running tool, needed to talk to the shell. */
	ctx: unknown;
	/** True when the app is hidden in the tray. */
	away?: Promise<boolean>;
}

/** One choice offered to the user. */
export interface QuestionOption {
	label: string;
	description?: string;
}

/** One question. The UI always adds a free-text box, so `options` may be empty. */
export interface UserQuestion {
	question: string;
	options: QuestionOption[];
	multiSelect: boolean;
}

/** What the UI receives (contract v1). */
export interface QuestionRequest {
	v: 1;
	questions: UserQuestion[];
}

/** Answer to one question: labels of the chosen options and/or free text. */
export interface UserAnswer {
	selected: string[];
	text: string;
}

/**
 * How a round of questions ended. `unanswered` = the timeout elapsed or the dialog was dismissed;
 * `away` = nothing was shown, because the app is hidden in the tray.
 */
export type AskOutcome =
	| { kind: "answered"; answers: UserAnswer[] }
	| { kind: "skipped" }
	| { kind: "unanswered" }
	| { kind: "away" };

/** Options that only repeat the free-text box, which the card always shows. */
const OTHER_LABEL = /^(other|something else|altro)\b[\s.…:]*$/i;

const oneLine = (v: unknown) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "");

/**
 * Validates and tidies the tool arguments. Tolerant on purpose (small local models send plain strings as
 * options or repeat them): only a call without any usable question is an error, whose text goes to the model.
 */
export function normalizeQuestions(
	raw: unknown,
): { ok: true; questions: UserQuestion[] } | { ok: false; error: string } {
	const questions: UserQuestion[] = [];
	for (const entry of Array.isArray(raw) ? raw : []) {
		const q = (entry ?? {}) as { question?: unknown; options?: unknown; multiSelect?: unknown };
		const question = typeof q.question === "string" ? q.question.trim() : "";
		if (!question) continue;
		const options: QuestionOption[] = [];
		for (const o of Array.isArray(q.options) ? q.options : []) {
			const label = oneLine(typeof o === "string" ? o : (o as { label?: unknown } | null)?.label);
			// Labels identify the answer, so they must be unique.
			if (!label || OTHER_LABEL.test(label) || options.some((x) => x.label === label)) continue;
			const description = oneLine((o as { description?: unknown } | null)?.description);
			options.push(description ? { label, description } : { label });
		}
		questions.push({ question, options, multiSelect: q.multiSelect === true });
	}
	if (questions.length === 0) {
		return { ok: false, error: `${ASK_TOOL} needs at least one question with a non-empty "question" text.` };
	}
	return { ok: true, questions };
}

/** Title of the `ctx.ui.input` request carrying `questions` to the UI. */
export function encodeRequest(questions: UserQuestion[]): string {
	const request: QuestionRequest = { v: 1, questions };
	return QUESTION_PREFIX + JSON.stringify(request);
}

/**
 * Decodes the UI's reply: `{"answers":[{"selected":[...],"text":"..."}]}` or `{"skipped":true}`.
 *
 * @param raw the dialog value; `undefined` when pi's timeout elapsed or the run was stopped
 */
export function decodeReply(raw: string | undefined, questions: UserQuestion[]): AskOutcome {
	if (raw === undefined) return { kind: "unanswered" };
	let reply: { answers?: unknown; skipped?: unknown } | null;
	try {
		reply = JSON.parse(raw);
	} catch {
		return { kind: "unanswered" };
	}
	if (reply?.skipped === true) return { kind: "skipped" };
	if (!Array.isArray(reply?.answers)) return { kind: "unanswered" };
	const list = reply.answers as ({ selected?: unknown; text?: unknown } | null)[];
	const answers = questions.map((q, i): UserAnswer => {
		const a = list[i];
		const chosen = Array.isArray(a?.selected) ? a.selected : [];
		return {
			// Only labels that were really offered count as a choice.
			selected: q.options.map((o) => o.label).filter((l) => chosen.includes(l)),
			text: typeof a?.text === "string" ? a.text.trim() : "",
		};
	});
	return { kind: "answered", answers };
}

/** Sentence added to the result once the soft limit is reached, or "" below it. */
export function softLimitNote(asked: number): string {
	if (asked < ASK_SOFT_LIMIT) return "";
	return `\n\nYou have asked ${asked} questions for this request (guideline: at most ${ASK_SOFT_LIMIT}). Do not ask more unless you really cannot continue: decide yourself and state your assumptions.`;
}

/** What the model reads after the questions, whatever happened. `asked` counts this round too. */
export function resultText(questions: UserQuestion[], outcome: AskOutcome, asked: number): string {
	if (outcome.kind === "skipped") {
		return "The user chose not to answer. Do not ask again: continue with the most reasonable assumption and state it briefly in your reply.";
	}
	if (outcome.kind === "unanswered") {
		return `The user did not answer within ${ASK_TIMEOUT_MS / 60_000} minutes. Do not ask again: continue with the most reasonable assumption and state it briefly in your reply.`;
	}
	if (outcome.kind === "away") {
		// The user reads the choices only in the final answer, so they must all be there. What cannot be
		// undone is left out: a wrong guess there is worse than an incomplete job.
		return (
			"The user is away (the app is in the background), so the questions were not shown. Do not repeat them: for each one choose the most reasonable option, preferring what is easy to undo, and complete the task. " +
			"If a choice would have effects that cannot be undone, leave that part out and say so. " +
			"At the end of your final answer add a short section, in the user's language, that lists each question with the choice you made and why, so the user can change it."
		);
	}
	const lines = questions.map((q, i) => {
		const a = outcome.answers[i];
		const parts = [...(a?.selected ?? []), ...(a?.text ? [`(in the user's words) ${a.text}`] : [])];
		return `${i + 1}. ${q.question}\n   Answer: ${parts.length > 0 ? parts.join("; ") : "(no answer: decide yourself)"}`;
	});
	return `The user answered:\n${lines.join("\n")}${softLimitNote(asked)}`;
}
