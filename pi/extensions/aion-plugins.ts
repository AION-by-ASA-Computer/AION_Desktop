/**
 * aion-plugins: tells pi which skills the chat's agent may use.
 *
 * Role: pi runs as ONE process for every chat, so the skills of an agent cannot be startup options
 * (`--skill` would need a restart each time the user moves to a chat with another agent). Instead the
 * shell writes the skills enabled for the agent about to answer into one JSON file right before each
 * prompt (`profile_activate` in `src-tauri/src/profiles.rs`), and this extension reads it at the start
 * of every run and REPLACES the skill list pi would send. One file is enough because only one turn
 * runs at a time. pi itself is started with `--no-skills`, so skills found in the user's own folders
 * (`~/.agents/skills`, ...) never leak into the app: the only skills the model sees are these.
 *
 * File format (`AION_ACTIVE_PLUGINS_FILE`): `{"version":1,"skills":[{"name","description","filePath"}]}`.
 * pi shows each skill's name, description and location in the prompt and the model opens `filePath`
 * with `read` when the task matches (progressive disclosure), so nothing else is needed here.
 *
 * Fallback if a future pi stops honouring a replaced `systemPromptOptions.skills`: pass each active
 * skill with `--skill <path>` and restart pi (`PiState::restart_if_idle`) when the active set changes.
 *
 * Loaded by the shell with `--extension` (`rpc_command` in `src-tauri/src/pi.rs`, which embeds this
 * source in the binary and passes the file's path in `AION_ACTIVE_PLUGINS_FILE`).
 */
import { readFileSync } from "node:fs";
import { dirname } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/** Version of the file format this extension understands; anything else is treated as "no skills". */
const FORMAT_VERSION = 1;

/** The skill fields pi needs to render the prompt, as written by the shell. */
interface ActiveSkill {
  name: string;
  description: string;
  filePath: string;
}

/**
 * Reads the active skills. Never throws: a missing, unreadable or malformed file means "no skills",
 * because a broken plugin must not stop the chat (unlike the agent instructions, which the shell
 * always writes and whose absence is a real error).
 */
function readActiveSkills(file: string): ActiveSkill[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return [];
  }
  const doc = parsed as { version?: unknown; skills?: unknown };
  if (doc?.version !== FORMAT_VERSION || !Array.isArray(doc.skills)) return [];
  // Entries missing a field are dropped one by one, so a single bad skill does not hide the others.
  return doc.skills.filter(
    (s): s is ActiveSkill =>
      typeof s?.name === "string" &&
      typeof s?.description === "string" &&
      typeof s?.filePath === "string" &&
      s.name !== "" &&
      s.filePath !== "",
  );
}

export default function aionPlugins(pi: ExtensionAPI) {
  pi.on("before_agent_start", (event) => {
    const file = process.env.AION_ACTIVE_PLUGINS_FILE;
    // No path means pi was started by hand, without the shell: leave pi's own skills alone.
    if (!file) return;
    // `systemPromptOptions` is the object pi renders the prompt from, and it is mutable here (pi docs,
    // "before_agent_start"), the same way `aion-prompt` edits `sections`. Assigning an empty list
    // matters: it clears the skills of the previous turn when the agent has none.
    event.systemPromptOptions.skills = readActiveSkills(file).map((s) => ({
      name: s.name,
      description: s.description,
      filePath: s.filePath,
      baseDir: dirname(s.filePath),
      disableModelInvocation: false,
    })) as typeof event.systemPromptOptions.skills;
  });
}
