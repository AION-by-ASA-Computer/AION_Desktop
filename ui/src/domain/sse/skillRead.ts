/**
 * Recognises the tool call that loads a skill, so the chat can say "Skill read: X"
 * instead of a bare `read path=/…/SKILL.md`.
 *
 * Skills are not preloaded in the prompt: the model only sees name + description and
 * opens the skill's `SKILL.md` with pi's generic `read` tool when it needs it (see
 * `docs/architettura.md`, "Plugin e skill"). From the UI's point of view that is an
 * ordinary `read`, so the only signal is the file name. Used by `TurnTimeline` (full
 * view via `WebResearchViews`) and `CompactTurnActivity` (compact view).
 */

/** Name of the file that defines a skill in the Agent Skills format. */
const SKILL_FILE = "SKILL.md";

/**
 * Pulls the file path out of a tool input. The input is normally an object, but the
 * streaming reducer can still hold the raw JSON string while arguments arrive.
 */
function inputPath(input: unknown): string {
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return "";
    }
  }
  if (obj == null || typeof obj !== "object") return "";
  const { path, file_path: filePath } = obj as Record<string, unknown>;
  const value = typeof path === "string" ? path : typeof filePath === "string" ? filePath : "";
  return value.trim();
}

/**
 * Returns the skill name when `toolName(input)` is a read of a skill's `SKILL.md`,
 * otherwise `null`. The name is the folder that holds the file (the Agent Skills
 * convention: `skills/<name>/SKILL.md`), which is also the name the model was shown.
 *
 * @param toolName tool name as reported by pi (`read`; compared case-insensitively).
 * @param input tool arguments (object, or JSON string while streaming).
 */
export function skillNameFromToolCall(toolName: string, input: unknown): string | null {
  if (toolName.toLowerCase() !== "read") return null;
  // Accept both separators: paths come from the user's OS (Windows too).
  const parts = inputPath(input).split(/[\\/]+/).filter(Boolean);
  const file = parts[parts.length - 1];
  if (!file || file.toLowerCase() !== SKILL_FILE.toLowerCase()) return null;
  // A SKILL.md with no folder in front has no usable name; fall back to a generic label.
  return parts.length >= 2 ? parts[parts.length - 2] : "";
}
