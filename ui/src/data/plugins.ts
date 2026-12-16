/**
 * Port `plugins`: installed plugins (Claude plugin format) and the user's own skills.
 *
 * Role: the UI side of `src-tauri/src/plugins/`. A plugin is a folder with skills (and, later, MCP
 * servers); the built-in `aion` plugin ships with the app, `personal` holds the skills the user writes,
 * and imported plugins come from a folder or zip. WHICH plugins an agent uses is not decided here: it is
 * the agent's `plugins` field, saved through the `profiles` port. Used by the Plugins screen
 * (`screens/plugins/`) and the Skills tab of the agent editor.
 */
import type { ImportPreview, PluginInfo, SkillInput } from '@/domain/entities'

/** Id of the plugin that holds the user's own skills. Reserved: an import can never use it. */
export const PERSONAL_PLUGIN_ID = 'personal'

/** Id of the plugin shipped with the app. Reserved, cannot be uninstalled. */
export const BUILTIN_PLUGIN_ID = 'aion'

/** Limits of a skill, the same as the Agent Skills standard (and the ones `src-tauri` enforces). */
export const SKILL_LIMITS = { name: 64, description: 1024, body: 50_000 } as const

/** Skill names: lowercase letters, digits and hyphens, as the Agent Skills standard requires. */
export const SKILL_NAME_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/

/** Error code carried by {@link PluginError}. */
export type PluginErrorCode =
  | 'skill_name_invalid'
  | 'skill_description_required'
  | 'skill_too_long'
  | 'skill_exists'
  | 'skill_not_found'
  | 'plugin_not_found'
  | 'plugin_builtin'
  | 'plugin_invalid'

/** Failure of a plugin operation the UI can explain. */
export class PluginError extends Error {
  /** Machine-readable reason, so the UI can show a translated message. */
  readonly code: PluginErrorCode
  constructor(code: PluginErrorCode) {
    super(code)
    this.name = 'PluginError'
    this.code = code
  }
}

/** Port `plugins`. */
export interface PluginsPort {
  /** Every installed plugin: built-in first, then the personal one, then the imported ones by name. */
  list(): Promise<PluginInfo[]>
  /**
   * First import step: ask the user for a folder, zip or single skill, copy it to staging and describe it.
   * Resolves to null when the user closes the file dialog without choosing.
   *
   * @throws PluginError `plugin_invalid` when the choice is not a plugin or skill
   */
  importInspect(): Promise<ImportPreview | null>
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
  /** The editable fields of a personal skill. @throws PluginError `skill_not_found` */
  getSkill(name: string): Promise<SkillInput>
  /** @throws PluginError when the name is invalid or taken, the description is empty or a field is too long */
  createSkill(input: SkillInput): Promise<void>
  /** Save the skill called `name` (the name itself never changes: it is the folder). @throws PluginError */
  updateSkill(name: string, input: SkillInput): Promise<void>
  /** @throws PluginError `skill_not_found` */
  deleteSkill(name: string): Promise<void>
}
