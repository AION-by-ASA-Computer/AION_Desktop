/**
 * Pure logic of the `aion-context` extension: what fills the model's context, and how much of it.
 *
 * Role: turns the messages of one model request into the groups the context meter of the composer
 * shows (instructions, plugins, tools used, conversation, summary). The model provider reports only a
 * total, never a split, so each piece is estimated from its length and the pieces are then scaled to
 * the real total. No pi import and no I/O, so it is tested in `ui/src/pi-extensions/`.
 * Used by: `aion-context.ts`. The payload is read by `ui/src/data/adapters/pi/translate.ts`.
 */

/** Widget key and payload version: the contract with `translateContextWidget` in the UI. */
export const CONTEXT_WIDGET = "aion-context";
export const CONTEXT_VERSION = 1;

/**
 * Free tokens below which pi summarises the older messages: pi's documented default
 * (`compaction.reserveTokens`). The app never writes that setting and pi does not expose its value
 * to extensions, so the default is repeated here.
 */
export const COMPACTION_RESERVE = 16384;

/** Characters per token and tokens per image: the same rough figures pi uses for its own estimates. */
const CHARS_PER_TOKEN = 4;
const IMAGE_TOKENS = 1200;

/** Entries kept per group; the rest is added up in one `other` entry, to keep the record small. */
const MAX_ITEMS = 12;

/** Groups in the order they are shown. */
export const CONTEXT_GROUPS = ["prompt", "plugins", "tools", "messages", "summary"] as const;
export type ContextGroup = (typeof CONTEXT_GROUPS)[number];

/** One entry of a group. `key` is a fixed word, a tool name, `mcp:<server>` or `skill:<name>`. */
export interface ContextItem {
	key: string;
	tokens: number;
}

export interface ContextPart {
	key: ContextGroup;
	tokens: number;
	items: ContextItem[];
}

/** What the extension publishes: names and token counts only, never text of the chat. */
export interface ContextPayload {
	v: typeof CONTEXT_VERSION;
	/** Tokens in the context now. */
	total: number;
	/** Context window declared by the model. */
	window: number;
	/** See {@link COMPACTION_RESERVE}. */
	reserve: number;
	/** Messages of the user and of the assistant in the context. */
	messages: number;
	parts: ContextPart[];
}

/** The fields read from pi's messages (docs: session-format.md, message-types.md). */
export interface ContextMessage {
	role: string;
	content?: unknown;
	/** `system` only: prompt sections by name; `null` removes one declared earlier. */
	sections?: Record<string, string | null>;
	toolsAdded?: { name: string }[];
	toolsRemoved?: { name: string }[];
	/** `toolResult` only. */
	toolCallId?: string;
	toolName?: string;
	/** `compactionSummary` and `branchSummary` only. */
	summary?: string;
}

type Block = { type?: string; text?: string; thinking?: string; id?: string; name?: string; arguments?: unknown };

/** Entry of the "instructions" group for each prompt section; the sections not listed are pi's own. */
const PROMPT_ITEMS: Record<string, string> = {
	agent_instructions: "agent",
	project_workspace: "project",
	attached_folders: "folders",
	side_thread: "thread",
};

/** Prompt sections that exist because of plugins: the skill list, and the servers pi reaches through codemode. */
const PLUGIN_SECTIONS: Record<string, string> = { skills: "skills", mcp_servers: "servers", codemode: "servers" };

const textTokens = (text: unknown) => (typeof text === "string" ? text.length / CHARS_PER_TOKEN : 0);
const jsonTokens = (value: unknown) => textTokens(JSON.stringify(value ?? ""));

/** Tokens of a message's content, which is a plain string or a list of blocks. */
function contentTokens(content: unknown): number {
	if (!Array.isArray(content)) return textTokens(content);
	return (content as Block[]).reduce((sum, b) => sum + (b.type === "image" ? IMAGE_TOKENS : textTokens(b.text)), 0);
}

/** Server of an MCP tool name (`mcp__<server>__<tool>`), or null for pi's and AION's own tools. */
function mcpServer(tool: string): string | null {
	return /^mcp__(.+?)__./.exec(tool)?.[1] ?? null;
}

/**
 * Name of the skill a `read` call opens, or null. Skills reach the model this way (`aion-plugins`), so
 * their text counts as "plugins" and not as an ordinary file read.
 */
function skillOf(call: Block): string | null {
	const path = (call.arguments as { path?: unknown } | undefined)?.path;
	if (call.name !== "read" || typeof path !== "string") return null;
	return /([^\\/]+)[\\/]SKILL\.md$/i.exec(path)?.[1] ?? null;
}

/**
 * Splits a model request into groups.
 *
 * @param messages the full transcript sent to the model, system messages included
 * @param total tokens measured by pi, or null when unknown (right after a compaction): the estimate stands in
 * @param window context window of the model
 */
export function describeContext(messages: ContextMessage[], total: number | null, window: number): ContextPayload {
	const groups = new Map<ContextGroup, Map<string, number>>(CONTEXT_GROUPS.map((g) => [g, new Map()]));
	const add = (group: ContextGroup, key: string, tokens: number) => {
		if (tokens <= 0) return;
		const items = groups.get(group)!;
		items.set(key, (items.get(key) ?? 0) + tokens);
	};

	// Later system messages patch the earlier ones, so only the state after the last one counts.
	const sections = new Map<string, string>();
	const tools = new Map<string, unknown>();
	// Where the result of each call goes: the same entry as the call itself.
	const calls = new Map<string, [ContextGroup, string]>();
	let count = 0;

	for (const m of messages) {
		if (m.role === "system") {
			for (const [name, text] of Object.entries(m.sections ?? {})) {
				if (text === null) sections.delete(name);
				else sections.set(name, text);
			}
			for (const tool of m.toolsRemoved ?? []) tools.delete(tool.name);
			for (const tool of m.toolsAdded ?? []) tools.set(tool.name, tool);
			add("prompt", "base", contentTokens(m.content));
		} else if (m.role === "assistant") {
			count += 1;
			const blocks = Array.isArray(m.content) ? (m.content as Block[]) : [{ type: "text", text: String(m.content ?? "") }];
			for (const b of blocks) {
				if (b.type === "thinking") add("messages", "reasoning", textTokens(b.thinking));
				else if (b.type === "toolCall") {
					const skill = skillOf(b);
					const target: [ContextGroup, string] = skill ? ["plugins", `skill:${skill}`] : ["tools", b.name ?? "other"];
					if (b.id) calls.set(b.id, target);
					add(...target, textTokens(b.name) + jsonTokens(b.arguments));
				} else add("messages", "assistant", textTokens(b.text));
			}
		} else if (m.role === "toolResult") {
			const target = calls.get(m.toolCallId ?? "") ?? (["tools", m.toolName ?? "other"] as [ContextGroup, string]);
			add(...target, contentTokens(m.content));
		} else if (m.role === "compactionSummary" || m.role === "branchSummary") {
			add("summary", "summary", textTokens(m.summary));
		} else if (m.role === "user") {
			count += 1;
			add("messages", "user", contentTokens(m.content));
		} else {
			// Messages added by extensions (plan mode) or by pi: instructions, not something the user wrote.
			add("prompt", "base", contentTokens(m.content));
		}
	}

	for (const [name, text] of sections) {
		if (PLUGIN_SECTIONS[name]) add("plugins", PLUGIN_SECTIONS[name], textTokens(text));
		else add("prompt", PROMPT_ITEMS[name] ?? "base", textTokens(text));
	}
	for (const [name, tool] of tools) {
		const server = mcpServer(name);
		if (server) add("plugins", `mcp:${server}`, jsonTokens(tool));
		else add("prompt", "core_tools", jsonTokens(tool));
	}

	let estimate = 0;
	for (const items of groups.values()) for (const tokens of items.values()) estimate += tokens;
	const used = Math.round(total ?? estimate);
	// The estimate is off by a factor that depends on language and tokenizer: spread it evenly.
	const scale = estimate > 0 ? used / estimate : 0;

	const parts: ContextPart[] = [];
	for (const key of CONTEXT_GROUPS) {
		const sorted = [...groups.get(key)!].map(([k, tokens]) => ({ key: k, tokens: tokens * scale })).sort((a, b) => b.tokens - a.tokens);
		if (sorted.length === 0) continue;
		const sum = (list: ContextItem[]) => list.reduce((s, i) => s + i.tokens, 0);
		const items = sorted.length > MAX_ITEMS ? [...sorted.slice(0, MAX_ITEMS - 1), { key: "other", tokens: sum(sorted.slice(MAX_ITEMS - 1)) }] : sorted;
		parts.push({ key, tokens: Math.round(sum(sorted)), items: items.map((i) => ({ key: i.key, tokens: Math.round(i.tokens) })) });
	}
	return { v: CONTEXT_VERSION, total: used, window, reserve: COMPACTION_RESERVE, messages: count, parts };
}
