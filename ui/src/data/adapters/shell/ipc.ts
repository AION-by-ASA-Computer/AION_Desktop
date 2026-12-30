/**
 * Typed wrappers of the Tauri commands that store conversations, folders, agents and chat files.
 *
 * Role: the only place of the `shell` adapters that calls `invoke` (same role as `pi/shell.ts` for
 * the pi lifecycle), so command names and payload shapes are spelled once. Commands live in
 * `src-tauri/src/store/commands.rs` (conversations/folders), `src-tauri/src/profiles.rs` (agents),
 * `src-tauri/src/agent_writer.rs` (improving an agent's instructions), `src-tauri/src/permissions/commands.rs`
 * (what the agent may do in a chat), `src-tauri/src/store/side_threads.rs` (side threads), `src-tauri/src/files.rs` (files), `src-tauri/src/projects/commands.rs`
 * (projects and their folders) and `src-tauri/src/documents/commands.rs` (restoring a document).
 * Argument names are camelCase here; Tauri maps them to the snake_case Rust parameters.
 *
 * Errors: the shell rejects with `{ code, message }` (`StoreError`). Folder codes become a
 * {@link FolderError}, profile codes a {@link ProfileError}, writer codes an {@link AgentWriterError} and permission
 * codes a {@link PermissionError}, project codes a {@link ProjectError}, so the UI can show a translated message; any other failure is rethrown
 * as a {@link ShellCommandError} carrying the code and the shell message. Update codes become an {@link UpdateError}.
 */
import { invoke, type Channel } from '@tauri-apps/api/core'
import type { ConnectorStatus, McpActionResult, PluginConfigValue, AgentProfile, AgentProfileInput, AttachmentRef, ImportPreview, MarketView, PluginInfo, SkillContent, SkillInput, ChatFolder, ChatHistoryMessage, ChatMessageInput, ConversationSummary, SessionFileRow, SideThreadAnchor, SideThreadSummary } from '@/domain/entities'
import type { ExplainCommandInput } from '@/data/permissions'
import type { ChatPermissions, PermissionMode, PluginRule } from '@/domain/permissions'
import type { TurnSegment } from '@/domain/sse/types'
import { AgentWriterError, type AgentWriterErrorCode, type AgentWriterInput } from '@/data/agent-writer'
import type { ForkResult } from '@/data/conversations'
import { FolderError, type FolderErrorCode } from '@/data/folders'
import { PermissionError, type PermissionErrorCode } from '@/data/permissions'
import { PluginError, type PluginErrorCode } from '@/data/plugins'
import { ProfileError, type ProfileErrorCode } from '@/data/profiles'
import { ProjectError, type ProjectErrorCode, type Project, type ProjectInstructions, type ProjectScan } from '@/data/projects'
import {
  AutomationError,
  type Automation,
  type AutomationErrorCode,
  type AutomationInput,
  type AutomationPatch,
  type AutomationRun,
  type AutomationStatus,
  type AutostartStatus,
} from '@/data/schedules'
import { UpdateError, type UpdateCheck, type UpdateErrorCode, type UpdateEvent } from '@/data/updater'

/** Codes the shell uses for folder failures (mirror of {@link FolderErrorCode}). */
const FOLDER_CODES: readonly string[] = ['folder_name_taken', 'folder_name_required', 'folder_name_too_long', 'folder_limit_reached', 'folder_not_found']

/** Codes the shell uses for agent failures (mirror of {@link ProfileErrorCode}). */
const PROFILE_CODES: readonly string[] = ['profile_name_required', 'profile_too_long', 'profile_not_found', 'profile_builtin', 'profile_invalid_look']

/** Codes the shell uses when improving an agent's instructions (mirror of {@link AgentWriterErrorCode}). */
const WRITER_CODES: readonly string[] = ['writer_invalid', 'writer_busy', 'writer_cancelled', 'writer_timeout', 'writer_failed']

/** Codes the shell uses for plugin and skill failures (mirror of {@link PluginErrorCode}). */
const PLUGIN_CODES: readonly string[] = [
  'skill_name_invalid',
  'skill_description_required',
  'skill_too_long',
  'skill_exists',
  'skill_not_found',
  'plugin_not_found',
  'plugin_builtin',
  'plugin_invalid',
  'skill_invalid',
  'plugin_reserved_id',
  'plugin_too_large',
  'plugin_unsafe_path',
  'plugin_unsafe_mcp',
  'invalid_id',
  'config_unknown_field',
  'config_invalid',
  'launch_invalid',
  'launch_unknown_variable',
  'keychain',
  'mcp_action_unknown',
  'server_not_found',
  'pi_unavailable',
  'mcp_busy',
  'mcp_timeout',
  'mcp_failed',
  'source_invalid',
  'download_failed',
  'download_too_large',
  'marketplace_invalid',
  'marketplace_exists',
  'marketplace_not_found',
  'marketplace_builtin',
  'source_unsupported',
  'connector_not_configured',
  'connector_tenant_invalid',
  'connector_sign_in_required',
  'connector_cancelled',
  'connector_timeout',
  'connector_refused',
  'connector_scope_missing',
  'connector_network',
  'connector_command_invalid',
  'connector_scopes_invalid',
]

/** Codes the shell uses for permission failures (mirror of {@link PermissionErrorCode}). */
const PERMISSION_CODES: readonly string[] = ['protected_path', 'folder_too_wide', 'permissions_unavailable']

/** Codes the shell uses for project failures (mirror of {@link ProjectErrorCode}). */
const PROJECT_CODES: readonly string[] = [
  'project_not_found',
  'project_name_required',
  'project_name_too_long',
  'project_description_too_long',
  'project_soul_too_long',
  'project_folder_missing',
  'project_folder_in_use',
  'project_folder_not_allowed',
  'conversation_not_in_project',
]

/** Codes the shell uses for automation failures (mirror of {@link AutomationErrorCode}). */
const AUTOMATION_CODES: readonly string[] = [
  'invalid_cron',
  'invalid_timezone',
  'invalid_input',
  'profile_missing',
  'project_access_lost',
  'project_not_found',
  'session_project_mismatch',
  'not_found',
  'automation_name_required',
  'automation_prompt_too_long',
  'automation_limit_reached',
]

/** Codes the shell uses for update failures (mirror of {@link UpdateErrorCode}). */
const UPDATE_CODES: readonly string[] = [
  'update_check_failed',
  'update_no_update',
  'update_turn_running',
  'update_already_installing',
  'update_unsupported',
  'update_download_failed',
  'update_install_failed',
]

/** Shape of a command failure as serialized by the shell. */
interface ShellError {
  code?: string
  message?: string
}

/** Any other shell failure: keeps the machine-readable `code` (e.g. `not_found`) for callers. */
export class ShellCommandError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'ShellCommandError'
    this.code = code
  }
}

/** Turn whatever `invoke` rejected with into a typed error (see module header). */
function mapError(err: unknown, cmd = ''): Error {
  const e = (typeof err === 'object' && err !== null ? err : {}) as ShellError
  if (e.code && FOLDER_CODES.includes(e.code)) return new FolderError(e.code as FolderErrorCode)
  if (e.code && PROFILE_CODES.includes(e.code)) return new ProfileError(e.code as ProfileErrorCode)
  if (e.code && WRITER_CODES.includes(e.code)) return new AgentWriterError(e.code as AgentWriterErrorCode, e.message)
  if (e.code && PLUGIN_CODES.includes(e.code)) return new PluginError(e.code as PluginErrorCode, e.message)
  if (e.code && PERMISSION_CODES.includes(e.code)) return new PermissionError(e.code as PermissionErrorCode)
  if (e.code && PROJECT_CODES.includes(e.code)) return new ProjectError(e.code as ProjectErrorCode, e.message)
  // Automation codes include generic ones (`not_found`, `invalid_input`) that other domains also emit,
  // so they only apply to the automation commands.
  if (cmd.startsWith('automation_') && e.code && AUTOMATION_CODES.includes(e.code)) return new AutomationError(e.code as AutomationErrorCode, e.message)
  if (e.code && UPDATE_CODES.includes(e.code)) return new UpdateError(e.code as UpdateErrorCode, e.message)
  if (err instanceof Error) return err
  return new ShellCommandError(e.code ?? 'unknown', e.message ?? (typeof err === 'string' ? err : 'shell command failed'))
}

/** `invoke` with error mapping; every wrapper below goes through it. */
async function call<T>(cmd: string, args?: Record<string, unknown>, options?: { headers: Record<string, string> }): Promise<T> {
  try {
    return await invoke<T>(cmd, args, options)
  } catch (err) {
    throw mapError(err, cmd)
  }
}

// --- conversations -----------------------------------------------------------------------------

export const convList = (folderId?: string) => call<ConversationSummary[]>('conv_list', { folderId: folderId ?? null })
export const convGet = (id: string) => call<ConversationSummary | null>('conv_get', { id })
export const convRename = (id: string, title: string) => call<void>('conv_rename', { id, title })
export const convUpdateMetadata = (id: string, metadata: Record<string, unknown>) => call<void>('conv_update_metadata', { id, metadata })
export const convSetProfile = (id: string, profileSlug: string) => call<void>('conv_set_profile', { id, profileSlug })
export const convDelete = (id: string) => call<string[]>('conv_delete', { id })
export const convHistory = (id: string) => call<ChatHistoryMessage[]>('conv_history', { id })
export const convUpsertMessage = (id: string, message: ChatMessageInput) => call<void>('conv_upsert_message', { id, message })
export const convDeleteMessage = (id: string, messageId: string) => call<void>('conv_delete_message', { id, messageId })
export const convPatchTimeline = (id: string, messageId: string, timeline: TurnSegment[]) => call<void>('conv_patch_timeline', { id, messageId, timeline })
export const convFork = (id: string, sourceMessageId: string, newContent: string) => call<ForkResult>('conv_fork', { id, sourceMessageId, newContent })

// --- folders -----------------------------------------------------------------------------------

export const folderList = () => call<ChatFolder[]>('folder_list')
export const folderCreate = (name: string) => call<ChatFolder>('folder_create', { name })
export const folderUpdate = (folderId: string, patch: { name?: string; position?: number }) =>
  call<ChatFolder>('folder_update', { folderId, name: patch.name ?? null, position: patch.position ?? null })
export const folderDelete = (folderId: string) => call<void>('folder_delete', { folderId })
export const folderMove = (conversationId: string, folderId: string | null) => call<void>('folder_move', { conversationId, folderId })

// --- side threads --------------------------------------------------------------------------------

/** Threads opened from the messages of a chat (`src-tauri/src/store/side_threads.rs`). */
export const sideThreadList = (conversationId: string) => call<SideThreadSummary[]>('side_thread_list', { conversationId })
/** Create a thread, or get the existing one of the same message and quote (`created: false`). */
export const sideThreadCreate = (conversationId: string, parentMessageId: string, anchor: SideThreadAnchor) =>
  call<SideThreadSummary>('side_thread_create', { conversationId, parentMessageId, anchor })

// --- agents (profiles) ---------------------------------------------------------------------------

export const profileList = () => call<AgentProfile[]>('profile_list')
export const profileGet = (slug: string) => call<AgentProfile>('profile_get', { slug })
export const profileCreate = (input: AgentProfileInput) => call<AgentProfile>('profile_create', { input })
export const profileUpdate = (slug: string, input: AgentProfileInput) => call<AgentProfile>('profile_update', { slug, input })
export const profileDelete = (slug: string) => call<void>('profile_delete', { slug })
/**
 * Hand the instructions of a chat's agent (and a side thread's context) to the pi of `lane`. Not part
 * of the port: only `pi/session-sync.ts` calls it.
 */
export const profileActivate = (conversationId: string, lane: string = 'main') => call<void>('profile_activate', { conversationId, lane })

/** Progress of {@link agentImproveInstructions} (`WriterEvent` in Rust): a piece to append, or "start again". */
export type WriterEvent = { type: 'delta'; text: string } | { type: 'reset' }
export const agentImproveInstructions = (requestId: string, input: AgentWriterInput, onEvent: Channel<WriterEvent>) =>
  call<string>('agent_improve_instructions', { requestId, input, onEvent })
export const agentImproveCancel = (requestId: string) => call<void>('agent_improve_cancel', { requestId })

// --- permissions of a chat -----------------------------------------------------------------------

export const permissionsGet = (conversationId: string) => call<ChatPermissions>('permissions_get', { conversationId })
export const permissionsSetMode = (conversationId: string, mode: PermissionMode) =>
  call<ChatPermissions>('permissions_set_mode', { conversationId, mode })
/** Explains the command of a permission card (`src-tauri/src/command_explainer.rs`). Errors: the `writer_*` codes. */
export const permissionExplain = (requestId: string, input: ExplainCommandInput, onEvent: Channel<WriterEvent>) =>
  call<string>('permission_explain', { requestId, input, onEvent })
export const permissionExplainCancel = (requestId: string) => call<void>('permission_explain_cancel', { requestId })
/** Opens the native folder dialog in the shell and attaches the pick to the chat. Null when cancelled. */
export const permissionsAttachFolder = (conversationId: string) =>
  call<ChatPermissions | null>('permissions_attach_folder', { conversationId })
export const permissionsDetachFolder = (conversationId: string, grantId: string) =>
  call<ChatPermissions>('permissions_detach_folder', { conversationId, grantId })

// --- plugins and skills ---------------------------------------------------------------------------

export const pluginList = () => call<PluginInfo[]>('plugin_list')
/** Opens the native file dialog in the shell; the WebView never handles a path. Null when cancelled. */
/** Opens the system dialog for a folder or a file: one dialog cannot offer both on Windows. */
export const pluginImportInspect = (kind: 'folder' | 'file') => call<ImportPreview | null>('plugin_import_inspect', { kind })
export const pluginImportMcp = (name: string, config: string) => call<ImportPreview>('plugin_import_mcp', { name, config })
/** Downloads the plugin at a pasted GitHub link and stages it like an import. */
export const pluginLinkInspect = (link: string) => call<ImportPreview>('plugin_link_inspect', { link })
/** Downloads entry `name` of a marketplace and stages it like an import. */
export const pluginMarketInspect = (marketplace: string, name: string) => call<ImportPreview>('plugin_market_inspect', { marketplace, name })
export const marketplaceList = () => call<MarketView[]>('marketplace_list')
export const marketplaceRefresh = (id?: string) => call<MarketView[]>('marketplace_refresh', { id })
export const marketplaceAdd = (repo: string) => call<MarketView>('marketplace_add', { repo })
export const marketplaceRemove = (id: string) => call<void>('marketplace_remove', { id })
export const marketplaceIcons = (marketplace: string, names: string[]) => call<Record<string, string>>('marketplace_icons', { marketplace, names })
export const pluginIcons = () => call<Record<string, string>>('plugin_icons')
export const pluginPermissionSet = (id: string, rule: PluginRule) => call<void>('plugin_permission_set', { id, rule })
export const pluginImportInstall = (stagingId: string, agents: string[]) => call<void>('plugin_import_install', { stagingId, agents })
export const pluginImportDiscard = (stagingId: string) => call<void>('plugin_import_discard', { stagingId })
export const pluginUninstall = (id: string) => call<void>('plugin_uninstall', { id })
// Read-only, any plugin. Tauri maps `pluginId` to the Rust parameter `plugin_id`.
export const pluginConfigGet = (id: string) => call<Record<string, PluginConfigValue>>('plugin_config_get', { id })
export const pluginConfigSet = (id: string, values: Record<string, string | null>) => call<void>('plugin_config_set', { id, values })
export const pluginLaunchSet = (id: string, server: string, text: string | null) => call<void>('plugin_launch_set', { id, server, text })
export const mcpAction = (action: string, plugin: string, server: string) => call<McpActionResult>('mcp_action', { action, plugin, server })
export const mcpCancel = () => call<void>('mcp_cancel')
// Gmail and Microsoft 365: signed in by the shell itself (`src-tauri/src/connectors/`).
export const connectorStatus = (plugin: string) => call<ConnectorStatus>('connector_status', { plugin })
export const connectorSignIn = (plugin: string) => call<ConnectorStatus>('connector_sign_in', { plugin })
export const connectorCancel = () => call<void>('connector_cancel')
export const connectorSignOut = (plugin: string) => call<ConnectorStatus>('connector_sign_out', { plugin })
export const pluginSkillGet = (pluginId: string, name: string) => call<SkillContent>('plugin_skill_get', { pluginId, name })
export const pluginStagedSkillGet = (stagingId: string, name: string) => call<SkillContent>('plugin_staged_skill_get', { stagingId, name })
export const skillGet = (name: string) => call<SkillInput>('skill_get', { name })
// The Rust commands take the whole skill as ONE parameter called `input`, so the fields must be nested.
export const skillCreate = (input: SkillInput) => call<void>('skill_create', { input })
/** The skill to save is found by `input.name`; `name` wins over the form because a skill is never renamed. */
export const skillUpdate = (name: string, input: SkillInput) => call<void>('skill_update', { input: { ...input, name } })
export const skillDelete = (name: string) => call<void>('skill_delete', { name })

// --- files -------------------------------------------------------------------------------------

/**
 * Upload raw bytes. The body travels as a raw IPC payload (no JSON/base64 overhead); metadata goes
 * in headers; the file name is percent-encoded because HTTP headers are ASCII-only.
 */
export function filesUpload(conversationId: string, name: string, mime: string, bytes: Uint8Array, uploadId?: string): Promise<AttachmentRef> {
  const headers: Record<string, string> = {
    // Conversation ids are safe ids (nothing to escape). The shell percent-decodes ONLY the file
    // name, so the mime is sent as is (it is ASCII by definition); encoding it would store
    // `text%2Fplain`.
    'x-conversation-id': conversationId,
    'x-file-name': encodeURIComponent(name),
    'x-file-mime': mime,
  }
  if (uploadId) headers['x-upload-id'] = uploadId
  return call<AttachmentRef>('files_upload', bytes as unknown as Record<string, unknown>, { headers })
}
export const filesList = (conversationId: string, subdir?: string) => call<SessionFileRow[]>('files_list', { conversationId, subdir: subdir ?? null })

/** Bytes of one file (binary IPC response). */
export async function filesRead(conversationId: string, relativePath: string): Promise<Uint8Array> {
  const data = await call<ArrayBuffer | Uint8Array | number[]>('files_read', { conversationId, relativePath })
  return data instanceof Uint8Array ? data : new Uint8Array(data)
}

/** Open a chat file with the OS default app; what cannot be opened is shown in Finder/Explorer. */
export const filesOpenExternal = (conversationId: string, relativePath: string) =>
  call<void>('files_open_external', { conversationId, relativePath })

/** Which paths quoted in a message exist: for each text, its longest existing prefix or null. */
export const localPathsResolve = (candidates: string[]) =>
  call<(string | null)[]>('local_paths_resolve', { candidates })

/** Show a file or folder quoted in a message selected in Finder / File Explorer. */
export const localPathReveal = (path: string) => call<void>('local_path_reveal', { path })

/** Save a copy of one file of the chat through a native save dialog; null = dialog closed. */
export const filesSaveCopy = (conversationId: string, relativePath: string) =>
  call<string | null>('files_save_copy', { conversationId, relativePath })

/** Save a PDF made by the UI through a native save dialog (raw IPC body, like {@link filesUpload}); null = dialog closed. */
export const filesSavePdf = (name: string, bytes: Uint8Array) =>
  call<string | null>('files_save_pdf', bytes as unknown as Record<string, unknown>, { headers: { 'x-file-name': encodeURIComponent(name) } })

/** App data folder, used to build asset-protocol URLs. */
export const appPaths = () => call<{ data_dir: string }>('app_paths')

// --- projects ----------------------------------------------------------------------------------
// Commands live in `src-tauri/src/projects/commands.rs`; the port is `@/data/projects`.

export const projectList = () => call<Project[]>('project_list')
export const projectGet = (slug: string) => call<Project>('project_get', { slug })
export const projectDefaultLocation = (name: string) => call<string>('project_default_location', { name })
/** Opens the native folder dialog in the shell. Null when cancelled; the path is for display only. */
export const projectPickFolder = () => call<{ pick_id: string; path: string } | null>('project_pick_folder')
export const projectCreate = (name: string, description: string | null, pickId: string | null, color: string | null) =>
  call<Project>('project_create', { name, description, pickId, color })
export const projectUpdate = (slug: string, name: string | null, description: string | null, color: string | null) =>
  call<Project>('project_update', { slug, name, description, color })
export const projectRelink = (slug: string, pickId: string) => call<Project>('project_relink', { slug, pickId })
export const projectDelete = (slug: string) => call<void>('project_delete', { slug })
export const projectSoulGet = (slug: string) => call<ProjectInstructions>('project_soul_get', { slug })
export const projectSoulPut = (slug: string, content: string) => call<ProjectInstructions>('project_soul_put', { slug, content })
export const projectScan = (slug: string) => call<ProjectScan>('project_scan', { slug })
export const projectReveal = (slug: string, path: string | null) => call<void>('project_reveal', { slug, path })
export const projectConversations = (slug: string, folderId: string | null) =>
  call<ConversationSummary[]>('project_conversations', { slug, folderId })
export const projectConvCreate = (slug: string, id: string, profile: string | null) =>
  call<ConversationSummary>('project_conv_create', { slug, id, profile })
export const projectFolderList = (slug: string) => call<ChatFolder[]>('project_folder_list', { slug })
export const projectFolderCreate = (slug: string, name: string) => call<ChatFolder>('project_folder_create', { slug, name })

/**
 * Copy raw bytes into the project folder (raw IPC body, metadata in headers like {@link filesUpload}).
 * Resolves with the relative path written; a taken name gets a suffix, nothing is overwritten.
 */
export async function projectFilesUpload(slug: string, name: string, bytes: Uint8Array, dir?: string): Promise<string> {
  const headers: Record<string, string> = {
    // Slugs are safe ids; the name and the folder are percent-encoded (headers are ASCII-only) and
    // decoded by the shell, which also rejects `..`, absolute paths and `.aion/`.
    'x-project-slug': slug,
    'x-file-name': encodeURIComponent(name),
  }
  if (dir) headers['x-project-dir'] = encodeURIComponent(dir)
  const out = await call<{ path: string }>('project_files_upload', bytes as unknown as Record<string, unknown>, { headers })
  return out.path
}

// --- automations -------------------------------------------------------------------------------
// Commands live in `src-tauri/src/automations/` and `lifecycle.rs`; the port is `@/data/schedules`.

export const automationList = (projectSlug: string | null) => call<Automation[]>('automation_list', { projectSlug })
export const automationCreate = (input: AutomationInput) => call<Automation>('automation_create', { input })
export const automationUpdate = (id: string, patch: AutomationPatch) => call<Automation>('automation_update', { id, patch })
export const automationDelete = (id: string) => call<void>('automation_delete', { id })
export const automationPause = (id: string) => call<Automation>('automation_pause', { id })
export const automationResume = (id: string) => call<Automation>('automation_resume', { id })
/** Starts a run in the background; resolves with the run id. */
export const automationRunNow = (id: string) => call<string>('automation_run_now', { id })
export const automationRuns = (id: string, limit: number | null) => call<AutomationRun[]>('automation_runs', { id, limit })
export const automationStatus = () => call<AutomationStatus>('automation_status')
export const autostartStatus = () => call<AutostartStatus>('autostart_status')
export const autostartSet = (enabled: boolean) => call<AutostartStatus>('autostart_set', { enabled })

// --- documents of the user (apply_file) -------------------------------------------------------

/** What "Ripristina originale" did (`Restored` in `src-tauri/src/documents/commands.rs`). */
export interface RestoredDocument {
  path: string
  restoredAt: string
}
/**
 * Puts back the original `apply_file` saved before replacing a file of the user. Fails with a
 * {@link ShellCommandError} whose code is `file_locked` (open in Word/Excel: close it and retry),
 * `backup_missing`, `not_found` or `restore_failed`.
 */
export const documentsRestoreBackup = (conversationId: string, backupId: string) =>
  call<RestoredDocument>('documents_restore_backup', { conversationId, backupId })
/**
 * Opens a document `apply_file` wrote with its default app, or shows it selected in Finder/Explorer
 * when it cannot be opened. Error codes: `not_found`, `file_missing`.
 */
export const documentsOpen = (conversationId: string, documentId: string) =>
  call<void>('documents_open', { conversationId, documentId })

// --- environment checks ------------------------------------------------------------------------

/** Answer of `git_bash_status` (`src-tauri/src/git_bash.rs`): is the bash pi's shell tool needs there? */
export interface GitBashStatus {
  /** This OS needs Git Bash (Windows only); when false nothing should be shown. */
  required: boolean
  found: boolean
  path: string | null
  /** Where to download Git for Windows. */
  download_url: string
}
export const gitBashStatus = () => call<GitBashStatus>('git_bash_status')

// --- updates -----------------------------------------------------------------------------------
// Commands live in `src-tauri/src/updater.rs`; the UI side is `shell/updater/`.

/** Asks whether a newer signed version exists (`disabled` in dev builds). */
export const updateCheck = () => call<UpdateCheck>('update_check')
/**
 * Downloads, verifies and installs the update found by the last check, then restarts the app (so a
 * successful call normally never returns). Call it only from the user's "Install and restart" click:
 * the shell refuses with `update_turn_running` while an agent turn is in progress.
 */
export const updateInstall = (onEvent: Channel<UpdateEvent>) => call<void>('update_install', { onEvent })

/**
 * Opens `url` in the system browser through the opener plugin. The shell's capability only allows
 * the Git for Windows download site and the Google Cloud and Microsoft Entra consoles (the guides of
 * the connectors); anything else is rejected there, not here.
 */
export const openExternalUrl = (url: string) => call<void>('plugin:opener|open_url', { url })

// --- pi sessions -------------------------------------------------------------------------------
// Used only by the pi chat adapter (`pi/session-sync.ts`); not part of any UI port.
// Commands live in `src-tauri/src/session.rs`.

/** One user message of a transcript with the pi entry it was sent as (`null` when unknown). */
export interface SessionUserMessage {
  id: string
  seq: number
  piEntryId: string | null
}

/** Where a branch forks from its parent, in pi terms (see `ParentFork` in Rust). */
export interface SessionParentFork {
  id: string
  /** Parent's pi session file; `null` when the parent never ran a turn. */
  sessionPath: string | null
  /** pi entry id of the parent's user message at the fork point, if recorded. */
  forkEntryId: string | null
  /** Zero-based index of that message among the parent's user messages. */
  forkOrdinal: number
}

/** Answer of `conv_session`. */
export interface SessionInfo {
  /** File pi must `switch_session` to; `null` for a branch that has no session yet. */
  sessionPath: string | null
  /**
   * Working folder of the chat (canonical path), where pi's tools run: `sessions/<root>/workspace`,
   * or the project folder on the user's disk for a chat of a project.
   */
  cwd: string
  /**
   * Folder of the chat group (`sessions/<root>`, canonical), where `uploads/` live. Explicit because
   * it is not the parent of `cwd` for a project chat.
   */
  sessionRoot: string
  /**
   * The shell rewrote a session header's `cwd` in this call (the project folder was relinked): pi
   * must `switch_session` again even if it already holds the file, or it keeps the old folder.
   */
  reload: boolean
  /** The shell created the file in this call. */
  created: boolean
  /** Fork point of a branch without session; `null` for roots or when it cannot be resolved. */
  parent: SessionParentFork | null
  userMessages: SessionUserMessage[]
}

/** Session file of a chat (created for a new root); `forceNew` gives a branch an empty session of its own. */
export const convSession = (id: string, forceNew?: boolean) => call<SessionInfo>('conv_session', { id, forceNew: forceNew ?? false })
/**
 * Bind the session file pi created (after `fork`) to a chat. Resolves to the FINAL path: the shell
 * moves a file written to the staging folder into the chat's own folder, and pi must switch to it.
 */
export const convSetSession = (id: string, path: string) => call<string>('conv_set_session', { id, path })
/** Record the pi entry id of a user message. */
export const msgSetPiEntry = (id: string, messageId: string, entryId: string) => call<void>('msg_set_pi_entry', { id, messageId, entryId })
