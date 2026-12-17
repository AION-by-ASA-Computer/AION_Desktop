/**
 * Port `plugins`: installed plugins (Claude plugin format) and the user's own skills.
 *
 * Role: the UI side of `src-tauri/src/plugins/`. A plugin is a folder with skills and MCP
 * servers; the built-in `aion` plugin ships with the app, `personal` holds the skills the user writes,
 * and imported plugins come from a folder or zip. WHICH plugins an agent uses is not decided here: it is
 * the agent's `plugins` field, saved through the `profiles` port. Used by the Plugins screen
 * (`screens/plugins/`) and the Skills tab of the agent editor.
 */
import type { ImportPreview, McpActionResult, PluginConfigValue, PluginInfo, SkillContent, SkillInput } from '@/domain/entities'

/** Id of the plugin that holds the user's own skills. Reserved: an import can never use it. */
export const PERSONAL_PLUGIN_ID = 'personal'

/** Id of the plugin shipped with the app. Reserved, cannot be uninstalled. */
export const BUILTIN_PLUGIN_ID = 'aion'

/** Limits of a skill, the same as the Agent Skills standard (and the ones `src-tauri` enforces). */
export const SKILL_LIMITS = { name: 64, description: 1024, body: 50_000 } as const

/** Skill names: lowercase letters, digits and hyphens, as the Agent Skills standard requires. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Error code carried by {@link PluginError}; the same codes as `src-tauri/src/plugins/` (see its `mod.rs`). */
export type PluginErrorCode =
  | 'skill_name_invalid'
  | 'skill_description_required'
  | 'skill_too_long'
  | 'skill_exists'
  | 'skill_not_found'
  | 'plugin_not_found'
  | 'plugin_builtin'
  | 'plugin_invalid'
  | 'skill_invalid'
  | 'plugin_reserved_id'
  | 'plugin_too_large'
  | 'plugin_unsafe_path'
  | 'plugin_unsafe_mcp'
  | 'invalid_id'
  | 'config_unknown_field'
  | 'config_invalid'
  | 'keychain'
  | 'mcp_action_unknown'
  | 'server_not_found'
  | 'pi_unavailable'
  | 'mcp_busy'
  | 'mcp_timeout'
  | 'mcp_failed'

/** Failure of a plugin operation the UI can explain. */
export class PluginError extends Error {
  /** Machine-readable reason, so the UI can show a translated message. */
  readonly code: PluginErrorCode
  /** Text the shell attached to the failure (for `mcp_failed`, what the server or pi said). Not translated. */
  readonly detail?: string
  constructor(code: PluginErrorCode, detail?: string) {
    super(code)
    this.name = 'PluginError'
    this.code = code
    this.detail = detail
  }
}

/** What an MCP action does on a server (see `mcp_action` in `src-tauri/src/mcp_bridge.rs`). */
export type McpAction = 'check' | 'login' | 'logout' | 'reconnect'

/** Port `plugins`. */
export interface PluginsPort {
  /** Every installed plugin: built-in first, then the personal one, then the imported ones by name. */
  list(): Promise<PluginInfo[]>
  /**
   * First import step: ask the user for a folder, zip or single skill, copy it to staging and describe it.
   * Resolves to null when the user closes the file dialog without choosing.
   *
   * @throws PluginError when the choice is not a plugin or skill (`plugin_invalid`, `skill_invalid`), uses a
   *   reserved name, is too big or is unsafe
   */
  importInspect(): Promise<ImportPreview | null>
  /**
   * First import step for one MCP server typed by the user: `config` is JSON (a lone server, a map or `{mcpServers}`).
   * The shell stages it as a plugin with only an `.mcp.json`; the rest of the flow is the usual install/discard.
   *
   * @throws PluginError (`plugin_invalid` for bad JSON or name, `plugin_unsafe_mcp`, `plugin_reserved_id`)
   */
  importMcp(name: string, config: string): Promise<ImportPreview>
  /** Second step: install what `importInspect` staged and switch it on for the agents with these slugs. */
  importInstall(stagingId: string, agents: string[]): Promise<void>
  /** Throw away a staged import the user decided not to install. */
  importDiscard(stagingId: string): Promise<void>
  /**
   * Remove an imported plugin; agents lose their reference to it.
   *
   * @throws PluginError `plugin_builtin` for the built-in and personal plugins
   */
  uninstall(id: string): Promise<void>
  /**
   * Read one skill of any plugin (built-in, personal or imported) for display. Read-only: editing
   * goes through `getSkill`/`updateSkill`, personal skills only.
   *
   * @throws PluginError `plugin_not_found`, `skill_not_found`, `invalid_id`, `skill_name_invalid`
   */
  readSkill(pluginId: string, name: string): Promise<SkillContent>
  /** The editable fields of a personal skill. @throws PluginError `skill_not_found` */
  getSkill(name: string): Promise<SkillInput>
  /** @throws PluginError when the name is invalid or taken, the description is empty or a field is too long */
  createSkill(input: SkillInput): Promise<void>
  /** Save the skill called `name` (the name itself never changes: it is the folder). @throws PluginError */
  updateSkill(name: string, input: SkillInput): Promise<void>
  /** @throws PluginError `skill_not_found` */
  deleteSkill(name: string): Promise<void>
  /**
   * What is stored for each configuration field of a plugin (API keys, folders…). A sensitive field only
   * says whether it is set: its value never comes back to the UI.
   *
   * @throws PluginError `plugin_not_found`, `invalid_id`
   */
  configGet(id: string): Promise<Record<string, PluginConfigValue>>
  /**
   * Save configuration values. `null` clears a field, a missing key is left as it is.
   *
   * @throws PluginError `config_unknown_field`, `config_invalid`, `keychain`
   */
  configSet(id: string, values: Record<string, string | null>): Promise<void>
  /**
   * Run an action on one MCP server of an installed plugin: check it works, sign in or out (OAuth, opens the
   * browser), or reconnect. Resolves with the status and the tools the server offers.
   *
   * @throws PluginError `mcp_busy` (an answer is being written), `mcp_timeout`, `mcp_failed` (the message is
   *   the error's `message`), `server_not_found`, `pi_unavailable`
   */
  mcpAction(action: McpAction, plugin: string, server: string): Promise<McpActionResult>
  /** Cancel a sign-in in progress. Harmless when none is. */
  mcpCancel(): Promise<void>
}
