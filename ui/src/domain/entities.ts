/**
 * Plain data shapes shared by the UI and the `@/data/*` ports.
 *
 * Role: the "vocabulary" of the data layer. The types mirror the ones the AION chat-ui components
 * already consume (`ConversationSummary`, `ChatHistoryMessage`, `ChatFolder`, ...), so the copied
 * components keep working unchanged, but they are declared here, with only the fields the desktop
 * reads, instead of being imported from the vendor HTTP client. Field names stay snake_case where
 * the components read them that way.
 * Source of the shapes: AION_Agents chat-ui `lib/api/aion.ts` and `lib/attachments.ts`
 * (commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Used by: every port in `data/*`, their adapters and (later) the shell/chat/dock components.
 */
import type { PluginRule } from './permissions'
import type { TurnSegment } from '@/domain/sse/types'

/** Reference to a file attached to a chat (path is relative to the chat's `sessions/<root>/` folder: `uploads/…` or `workspace/…`). */
export interface AttachmentRef {
  relative_path: string
  original_name?: string | null
  mime?: string | null
  /** PDF and Office uploads: relative path of the Markdown text extracted by the shell (what the agent reads). */
  text_path?: string | null
  /** Such uploads without `text_path`: why (`unreadable`, `no_text`, `no_runtime`, `timeout`, `failed`). */
  text_error?: string | null
}

/** One row of the sidebar: a chat, a branch of a chat or a side thread. */
export interface ConversationSummary {
  id: string
  profile_slug: string
  title?: string | null
  message_count?: number
  /** Free-form per-chat settings (favorite flag, model, reasoning level, ...). */
  metadata?: Record<string, unknown>
  updated_at?: string | null
  created_at?: string | null
  /** Set on side threads (child conversations); the sidebar list excludes them. */
  parent_conversation_id?: string | null
  /** Side threads only: message and passage the thread was opened from, and its chat's title. */
  parent_message_id?: string | null
  parent_title?: string | null
  anchor?: SideThreadAnchor | null
  /** Number of live side threads opened from this chat. */
  thread_count?: number
  /** Sidebar folder; null/absent means "Recent". */
  folder_id?: string | null
  /** Set on a branch (fork made by editing an older message): the chat it was forked from. */
  forked_from_id?: string | null
  /** First chat of the branch tree; null on a root chat. */
  root_conversation_id?: string | null
  /** Project of the chat (`data/projects.ts`); null/absent for a classic chat. Set by the shell. */
  project_slug?: string | null
  project_name?: string | null
  /** Colour the user picked for that project; null = derived from the slug (`colorOf`). */
  project_color?: string | null
  /** Folder of that project: the chat's `workspace/...` files live there. */
  project_root?: string | null
}

/** One variant of an edited message (see {@link MessageBranchInfo}). */
export interface MessageBranchVariant {
  conversation_id: string
  message_id: string
  index: number
}

/** Branch navigator data of a message that exists in several versions. */
export interface MessageBranchInfo {
  total: number
  /** 1-based position of this version (shown as "current_index / total"). */
  current_index: number
  prev_branch_conversation_id: string | null
  next_branch_conversation_id: string | null
  variants?: MessageBranchVariant[]
}

/** A tool call recorded on a legacy (pre-timeline) assistant message. */
export interface ChatHistoryStep {
  id: string
  name: string
  type: string
  input?: string
  output?: string
  is_error: boolean
  created_at: string
}

/** A file produced by the agent and attached to a stored message. */
export interface ChatHistoryArtifact {
  id: string
  storage_key: string
  original_name: string
  mime: string
  size_bytes: number
  kind: string
  created_at: string
}

/** A message as stored in a conversation and re-read after every turn. */
export interface ChatHistoryMessage {
  id: string
  role: string
  /** Plain text of the message (for assistant messages: the concatenated text segments). */
  content: string
  reasoning?: string
  tool_name?: string
  tool_call_id?: string
  created_at: string
  /** 1-based position inside the conversation, assigned by the store. */
  seq: number
  steps?: ChatHistoryStep[]
  artifacts?: ChatHistoryArtifact[]
  /** Interleaved display order of text/reasoning/tool segments (same union as live streaming). */
  timeline?: TurnSegment[] | null
  metadata?: { plan_id?: string; plan_task_id?: string }
  rating?: number | null
  feedback_comment?: string | null
  archived?: boolean
  archived_reason?: string | null
  branches?: MessageBranchInfo
  /** Files attached to a user message (chips under the bubble). */
  attachments?: AttachmentRef[]
}

/** A message to store: `seq` and (optionally) `created_at` are assigned by the store. */
export type ChatMessageInput = Omit<ChatHistoryMessage, 'seq' | 'created_at'> & { created_at?: string }

/** A sidebar folder (purely organisational). */
export interface ChatFolder {
  id: string
  name: string
  /** Ascending sidebar order. */
  position: number
  /** Chats in the folder (not archived, no side threads/branches). */
  conversation_count: number
  created_at?: string | null
  updated_at?: string | null
}

/** An agent profile selectable in the composer. */
export interface ProfileRow {
  name: string
  description?: string
  slug?: string
  /** Base model and reasoning defaults applied when the profile is selected (null = system default). */
  llm_provider?: string | null
  reasoning_level?: string | null
}

/** Fields of an agent the user edits. */
export interface AgentProfileInput {
  name: string
  description: string
  /** The agent's prompt; empty means the model gets no extra instructions. */
  instructions: string
  /**
   * Plugins and skills this agent uses. Omitted = "keep what is stored" on save, and the default
   * (only the built-in `aion` plugin on) for an agent that never chose.
   */
  plugins?: AgentPluginSelection
  /**
   * Colour id from `AGENT_COLORS`. Omitted = "keep what is stored" on save; an agent that never chose has
   * none and the UI shows a stable default. Presentation only: it never reaches the model.
   */
  color?: string
  /** Symbol id from `AGENT_SYMBOLS`; same rules as `color`. */
  symbol?: string
}

/** What one agent decided about one plugin. */
export interface AgentPluginChoice {
  enabled: boolean
  /** Skills of the plugin switched off; a skill added by a later update is therefore on by default. */
  disabledSkills: string[]
  /** MCP servers of the plugin switched off; a server added by a later update is therefore on by default. */
  disabledServers?: string[]
  /** Tools the user allowed for good on this agent, as `<server>/<tool>`; the app stops asking about them. */
  allowedTools?: string[]
}

/** Per-agent plugin selection, keyed by plugin id (mirror of `agent.json` `plugins` in the shell). */
export type AgentPluginSelection = Record<string, AgentPluginChoice>

/** Where a plugin came from. `builtin` ships with the app, `personal` holds the user's own skills. */
export type PluginOrigin = 'builtin' | 'personal' | 'import'

/** One skill of a plugin, as listed (the body is read apart with `plugins.getSkill`). */
export interface SkillSummary {
  name: string
  /** Label for the tree: the first `# heading` of the instructions, or the name when there is none. */
  title: string
  description: string
}

/** One skill in full, read-only, for the reader of the plugins page (`plugins.readSkill`). */
export interface SkillContent {
  name: string
  title: string
  description: string
  /** The instructions, Markdown, without the frontmatter. Untrusted for imported plugins. */
  body: string
  /** The whole `SKILL.md` as stored, for the "source" view. */
  source: string
}

/** One MCP server a plugin declares (mirror of `ServerInfo` in `src-tauri/src/plugins/mcp.rs`). */
export interface McpServerInfo {
  name: string
  /** `stdio` runs a program on this computer, `http` calls a URL, `other` is not supported. */
  transport: 'stdio' | 'http' | 'other'
  /** The command line or URL that will run or be called: the plugin's, or the user's own when they changed it. */
  target: string
  /** What the plugin declares; present only when the user changed it (`plugins.setLaunch`). */
  original?: string
  /** The plugin was updated since the user's change and now declares something else. */
  originalUpdated?: boolean
  /** Stable code of why this app cannot run it (`unsupported_transport:sse`, `auth`…); absent when it can. */
  unsupported?: string
  /** Program a local server needs that is not installed on this computer (`npx`, `uvx`, `docker`…). */
  missing?: string
}

/** One value a plugin asks the user for (mirror of `ConfigField` in `src-tauri/src/plugins/mcp.rs`). */
export interface PluginConfigField {
  key: string
  /** `string`, `number`, `boolean`, `directory` or `file`: how the input is shown. */
  kind: string
  title: string
  description: string
  required: boolean
  default: string | null
  /** Stored in the OS keychain; the UI never receives the value back, only whether it is set. */
  sensitive: boolean
}

/** What is stored for one field: the value for a normal field, only the `set` flag for a sensitive one. */
export interface PluginConfigValue {
  value: string | null
  set: boolean
}

/**
 * State of a connector (Gmail, Microsoft 365): a built-in plugin whose account the app signs in to with the OAuth
 * app of the user's company. Never carries a token or a secret.
 */
export interface ConnectorStatus {
  /** Every required value of the company's app is filled in. */
  configured: boolean
  signedIn: boolean
  /** Address of who signed in, when the provider said it. */
  account: string | null
  /** The sign-in worked but the first call did not (an API not enabled, say): what the service answered. */
  warning?: string
}

/** State of an MCP server after an action (`mcpAction`). */
export type McpStatus = 'connected' | 'needs_login' | 'pending' | 'failed' | 'unknown'

/** A tool a server offers; `readOnly` is the server's own declaration, which the app trusts only to skip a question. */
export interface McpToolInfo {
  name: string
  description: string
  readOnly: boolean
}

/** Outcome of an MCP action on one server. */
export interface McpActionResult {
  ok: boolean
  /** Text produced by pi for the user (sign-in link, error…). May be empty. */
  message: string
  status: McpStatus
  tools: McpToolInfo[]
}

/** An installed plugin, as the `plugins` port lists it. */
/**
 * What a folder under `plugins/` really is, derived by the shell on every listing (never stored):
 * a real `plugin` (manifest, bundle), the `skills` of the user's personal pseudo-plugin, or a lone MCP `server`
 * imported without a plugin around it. The picker uses it to put each thing in the right tab.
 */
export type PluginKind = 'plugin' | 'skills' | 'server'

export interface PluginInfo {
  id: string
  name: string
  version: string
  description: string
  origin: PluginOrigin
  kind: PluginKind
  skills: SkillSummary[]
  /** MCP servers the plugin declares, with what each one runs or calls and whether this app supports it. */
  mcpServers: McpServerInfo[]
  /** Values the user has to fill in for those servers (API keys, folders…). */
  configFields: PluginConfigField[]
  /** Components of the Claude plugin format that AION ignores (commands, agents, hooks…). */
  unsupported: string[]
  /** The plugin folder holds files that look like scripts the model could run. */
  hasScripts: boolean
  /** GitHub repository, commit and marketplace of a downloaded plugin; absent for a folder or zip. */
  source?: PluginSource
  /** Set when the plugin is damaged: it is listed but none of its skills is used. */
  error?: string
  /** When its tools ask before running; missing means `chat`. */
  permission?: PluginRule
}

/** Where a downloaded plugin came from, as recorded at install time (`installed.json`). */
export interface PluginSource {
  /** Id of the marketplace it was installed from; absent for a pasted GitHub link. */
  marketplace?: string
  /** `owner/name` on GitHub. */
  repo: string
  /** Full commit SHA that was installed. */
  commit: string
  /** Folder of the plugin in the repository, empty for the root. */
  path: string
}

/**
 * Where a marketplace entry's files are. `github` entries can be installed; `unsupported` ones carry a stable
 * `reason`: `command` (runs a program), `npm`/`pip` (package registries), `host` (not GitHub), `name` (the name
 * is not a valid plugin id), `invalid` (malformed).
 */
export type MarketEntrySource =
  | { kind: 'github'; repo: string; commit?: string; ref?: string; path: string }
  /** A folder of this computer: only development builds follow local catalogs. */
  | { kind: 'local'; path: string }
  | { kind: 'unsupported'; reason: string }

/** One entry of a marketplace catalog (Claude `marketplace.json`, reduced by the shell). */
export interface MarketPlugin {
  /** Entry name: also the plugin id once installed. */
  name: string
  displayName?: string
  description: string
  category?: string
  author?: string
  /** Always an `https` link. */
  homepage?: string
  version?: string
  tags: string[]
  source: MarketEntrySource
}

/** A catalog as last read from a marketplace. */
export interface MarketCatalog {
  id: string
  repo: string
  /** Commit the catalog was read at. */
  commit: string
  /** When it was read, Unix seconds. */
  fetchedAt: number
  name: string
  description: string
  owner?: string
  plugins: MarketPlugin[]
  /** Old entry name → new one (null = withdrawn). */
  renames: Record<string, string | null>
}

/** A marketplace the user follows, with its cached catalog and the outcome of the last refresh. */
export interface MarketView {
  id: string
  repo: string
  /** Absent until the first successful refresh. */
  catalog?: MarketCatalog
  /** Error code of the last refresh (a `PluginErrorCode`), when it failed. */
  error?: string
  /** The official marketplace: always followed, so it cannot be removed. */
  builtin: boolean
}

/** Result of the first import step: a plugin copied to a staging area, waiting for the user's OK. */
export interface ImportPreview {
  stagingId: string
  plugin: PluginInfo
  /** Things the user should know before installing (scripts that can run, ignored components…). */
  warnings: string[]
}

/** Editable fields of a personal skill (`SKILL.md`: frontmatter name and description, then the body). */
export interface SkillInput {
  name: string
  description: string
  body: string
}

/** A full agent, as the `profiles` port returns it. Assignable to {@link ProfileRow}. */
export interface AgentProfile extends AgentProfileInput {
  /** Stable id, stored on the conversations (`profile_slug`); it does not change on rename. */
  slug: string
  /** The AION agent: always present, editable, not deletable. */
  builtin: boolean
  /** ISO timestamp; empty for the built-in agent until its first edit. */
  updated_at: string
  /** Always resolved by the port: an agent that never chose has only the built-in `aion` plugin on. */
  plugins: AgentPluginSelection
}

/** Text-quote anchor of a side thread inside its source assistant message. */
export interface SideThreadAnchor {
  quote: string
  prefix?: string
  suffix?: string
}

/** A side thread: a child conversation opened from a passage of an assistant message. */
export interface SideThreadSummary {
  id: string
  title?: string | null
  parent_conversation_id: string
  parent_message_id: string
  anchor: SideThreadAnchor
  message_count?: number
  profile_slug?: string
  created_at?: string | null
  updated_at?: string | null
  /** Only in the answer of `create`: false when the thread of that passage already existed. */
  created?: boolean
}

/** A file of a chat as listed in the dock (uploads or files written by the agent). */
export interface SessionFileRow {
  relative_path?: string
  name?: string
  mime?: string
  size_bytes?: number
  /**
   * Last modification time (ms since the Unix epoch); only the disk listing of the shell sets it.
   * Used to attach a file to the chat turn that produced it (`chat/lib/turn-output-files.ts`).
   */
  modified_ms?: number
}

/** One tool call of the chat's tool ledger (what the agent read/wrote), shown in the dock. */
export interface ToolLedgerEntry {
  seq?: number
  ts?: number
  tool?: string
  target?: string
  ok?: boolean
  chars?: number
  path?: string | null
  dur_ms?: number | null
}

/** A model the user can pick, as offered by the agent runtime. */
export interface ModelOption {
  /** Stable id used on the wire: `provider/modelId`. */
  slug: string
  /** Label shown in the model chip. */
  display_name: string
  /** Secondary label (the provider). */
  description: string
  /** True for the model the runtime currently uses. */
  is_default: boolean
  /** Tokens the model accepts, as declared to the runtime; absent for a local model that is stopped. */
  context_window?: number
  /** Whether the model can be picked now (a key is configured). */
  enabled: boolean
  /** Where it runs: on this computer (`local`) or through a remote provider API (`cloud`). Absent = cloud. */
  kind?: 'local' | 'cloud'
  /**
   * Set only for a local model that is downloaded but not running: picking it first starts it
   * (see `useChatModels`). Absent for models pi already serves.
   */
  localStart?: { modelId: string; quantId: string }
  /** Local models only: true while the engine is serving this model (green dot in the picker). */
  running?: boolean
  /** Why a model cannot be picked right now (e.g. its engine is not installed); shown as a hint. */
  unavailableReason?: string
}

/** Reasoning level of a turn, as understood by pi's `set_thinking_level`. */
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** The (single, local) user of the desktop app. */
export interface LocalUser {
  user_id: string
  identifier: string
  display_name: string
}
