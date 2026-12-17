/**
 * aion-prompt: adds the instructions of the chat's agent (profile) to pi's system prompt.
 *
 * Role: pi runs as ONE process for every chat, so an agent's instructions cannot be a startup option
 * (`--append-system-prompt` would need a restart each time the user moves to a chat with another
 * agent). Instead the shell writes the instructions of the agent about to answer into one file right
 * before each prompt (`profile_activate` in `src-tauri/src/profiles.rs`), and this extension reads it
 * at the start of every run. One file is enough because only one turn runs at a time.
 *
 * The same channel carries the folders the user attached to the chat (`AION_ATTACHED_FOLDERS_FILE`,
 * written by `profile_activate`): they are real folders of the user, not copies, and the model must
 * know where they are because nothing else tells it.
 *
 * Loaded by the shell with `--extension` (`rpc_command` in `src-tauri/src/pi.rs`, which embeds this
 * source in the binary and passes the file's path in `AION_AGENT_PROMPT_FILE`).
 * See docs/architettura.md, "Da profilo a processo pi".
 */
import { readFileSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Tag of the system prompt section owned by this extension (pi renders it as `<agent_instructions>`). */
const SECTION = "agent_instructions";

/** Tag of the section that lists the attached folders (rendered as `<attached_folders>`). */
const FOLDERS_SECTION = "attached_folders";

/**
 * Absolute paths of the attached folders, or none. A missing or damaged file means "none": the
 * folders only inform the model, what the agent may do is decided by the shell on every tool call.
 */
function attachedFolders(): string[] {
  const file = process.env.AION_ATTACHED_FOLDERS_FILE;
  if (!file) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter((p): p is string => typeof p === "string" && p !== "") : [];
  } catch {
    return [];
  }
}

/**
 * Why a preface: pi's own prompt opens with a coding-assistant persona, which would otherwise compete
 * with an agent that has another job.
 */
const PREFACE =
  "The user configured you as the agent described below. Where these instructions conflict with the role or tone described elsewhere in this prompt, follow these instructions.";

export default function aionPrompt(pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    const file = process.env.AION_AGENT_PROMPT_FILE;
    // No path means pi was started by hand, without the shell: nothing to add. With a path, a missing
    // file throws on purpose (pi reports it as `extension_error`), because the shell always creates it.
    const instructions = file ? readFileSync(file, "utf8").trim() : "";
    // `sections` rather than returning `systemPrompt`: pi then sends only the section that changed,
    // so switching agents does not throw away the cached prompt prefix (pi docs, "before_agent_start").
    const { sections } = event.systemPromptOptions;
    if (instructions) sections[SECTION] = `${PREFACE}\n\n${instructions}`;
    // Deleting matters: without it an agent with no instructions could keep the previous one's.
    else delete sections[SECTION];

    // Paths are written as JSON strings: a folder name is data, so it can never read as an instruction.
    const folders = attachedFolders();
    if (folders.length > 0) {
      sections[FOLDERS_SECTION] =
        "The user attached these folders of their computer to this chat. They are the user's real folders, not copies: " +
        "read and change the files in place, with the absolute paths below, and mention it when you change something there.\n" +
        folders.map((p) => `- ${JSON.stringify(p)}`).join("\n");
    } else delete sections[FOLDERS_SECTION];
  });
}
