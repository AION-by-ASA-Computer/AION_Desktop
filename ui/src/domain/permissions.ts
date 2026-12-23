/**
 * What the agent may do in a chat, and the questions it raises: plain types shared by the permission menu,
 * the approval cards and the adapters.
 *
 * Role: mirror of `src-tauri/src/permissions/mod.rs`, which takes every decision. Nothing here (or anywhere
 * in the UI) decides whether a tool may run.
 */

/** How much the agent may do without asking. Chosen per chat; a new chat starts from `auto`. */
export type PermissionMode = 'ask' | 'auto' | 'full'

export const PERMISSION_MODES: readonly PermissionMode[] = ['ask', 'auto', 'full']

/** When the tools of one plugin ask, in every chat: as the chat's mode says, always, or never. */
export type PluginRule = 'chat' | 'ask' | 'allow'

export const PLUGIN_RULES: readonly PluginRule[] = ['chat', 'ask', 'allow']

export type PathAccess = 'read' | 'write'

/**
 * Something enabled in one chat. `id` is what takes it back, and only for `folder`: the others come from
 * answers on cards and are not listed anywhere.
 */
export type PermissionGrant = { id: string } & (
  /** A folder the user attached to the chat ("pointed at", not copied): shown as a chip in the composer. */
  | { kind: 'folder'; path: string }
  | { kind: 'path'; path: string; directory: boolean; access: PathAccess }
  | { kind: 'command'; command: string }
  /** One tool of a plugin, by the name pi gives it. */
  | { kind: 'plugin_tool'; tool: string }
)

/** Mode and grants of one chat, as the permission menu and the folder chips show them. */
export interface ChatPermissions {
  mode: PermissionMode
  grants: PermissionGrant[]
}

/**
 * Answers a question can offer. The strings travel to the shell as they are.
 * `copy` and `retry` belong to `apply_file`: save the result next to the original, or try again once the
 * user closed the file in Word or Excel.
 */
export const PERMISSION_CHOICES = ['once', 'chat_file', 'chat_folder', 'chat_command', 'chat_tool', 'copy', 'retry', 'deny'] as const
export type PermissionChoice = (typeof PERMISSION_CHOICES)[number]

/** Why a question deserves attention. */
export const PERMISSION_WARNINGS = ['network', 'app_data', 'secrets', 'env_file', 'git_internals', 'unverifiable'] as const
export type PermissionWarning = (typeof PERMISSION_WARNINGS)[number]

/** A question about one tool call, as the shell describes it (`Details` in Rust). */
export interface PermissionRequest {
  /**
   * `packages`: Python packages for the chat's own environment (`sandbox_install`).
   * `apply`: a document the agent generated would replace `path` (`apply_file`), after a backup.
   * `locked`: that document is open in another program, so it could not be replaced yet.
   * `plugin`: a tool of one of the agent's plugins that may change something.
   * `tool` is one this version of the app does not know, such as an MCP tool of a server the agent does not have.
   */
  kind: 'path' | 'command' | 'packages' | 'apply' | 'locked' | 'plugin' | 'tool'
  tool: string
  access?: PathAccess
  /** `path`, when writing: whether the file is new, changed in part or replaced as a whole. */
  change?: 'create' | 'edit' | 'replace'
  /** The real file, after following links. */
  path?: string
  /** The folder `chat_folder` would enable. */
  folder?: string
  /** The whole command, never shortened. */
  command?: string
  /** `command`: what the agent says it does, in plain words. Its claim, not a verified fact; may be missing. */
  description?: string
  /** Arguments of a plugin's or unknown tool. */
  input?: unknown
  /** `apply`: the generated file, as the agent named it. */
  source?: string
  /** `apply`: what the agent says it changed. */
  summary?: string
  /** The packages `sandbox_install` would install, as the agent wrote them. */
  packages?: string[]
  warnings: PermissionWarning[]
  options: PermissionChoice[]
}
