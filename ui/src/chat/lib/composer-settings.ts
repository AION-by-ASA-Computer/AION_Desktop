/**
 * Pure helpers for the composer's per-turn settings: reasoning level mapping, stored preferences
 * and the attachment rules.
 *
 * Role: the web composer keeps "thinking on/off + effort (min/medium/max)", the chosen model and the
 * tools view in localStorage and in the conversation metadata. pi speaks `ThinkingLevel`
 * (`off|minimal|low|medium|high|xhigh`), so this module is the one place that translates between the
 * two vocabularies and that owns the storage keys. Everything is side-effect free except the two
 * small `read/write` helpers, which swallow storage failures (private mode, quota).
 * Used by: `useComposerSettings`, `Composer`, `ChatView`.
 */
import type { ModelOption, ThinkingLevel } from '@/domain/entities'
import type { AgentMode } from '@/chat/types'
import type { ToolsViewMode } from '@/chat/components/WebResearchViews'

/** Effort the user can pick in the composer (the web vocabulary). */
export type ReasoningEffort = 'min' | 'medium' | 'max'

/** Settings applied to the next turn. */
export type ComposerSettings = {
  /** Model slug (`provider/modelId`) or null for "default model". */
  model: string | null
  thinkingEnabled: boolean
  effort: ReasoningEffort
  toolsView: ToolsViewMode
  /**
   * Plan Mode chip ("Normale"/"Piano"). Per chat only: it is stored in the conversation metadata but
   * never remembered as the "last choice", so a new chat always starts in Normale.
   */
  agentMode: Extract<AgentMode, 'normal' | 'plan'>
}

/** localStorage keys (same names as the web app so a future settings sync stays trivial). */
export const STORAGE_KEYS = {
  thinkingEnabled: 'aion_last_thinking_enabled',
  effort: 'aion_last_reasoning_effort',
  toolsView: 'aion_chat_tools_view',
  model: 'aion_last_llm_provider',
} as const

/** Keys of the conversation metadata that remember the per-chat choice. */
export const METADATA_KEYS = {
  thinkingEnabled: 'thinking_enabled',
  effort: 'reasoning_effort',
  model: 'llm_provider_name',
  agentMode: 'agent_mode',
} as const

const TOOLS_VIEWS: ToolsViewMode[] = ['compact', 'partial', 'full', 'hidden']

/** Map the composer's choice to pi's reasoning level; `max` is `high` (`xhigh` is model-specific). */
export function thinkingLevelFor(enabled: boolean, effort: ReasoningEffort): ThinkingLevel {
  if (!enabled) return 'off'
  if (effort === 'min') return 'minimal'
  if (effort === 'max') return 'high'
  return 'medium'
}

/** Parse a stored effort; anything unknown is `medium`. */
export function parseEffort(value: unknown): ReasoningEffort {
  return value === 'min' || value === 'max' ? value : 'medium'
}

/** Parse a stored tools view; anything unknown is `compact`. */
export function parseToolsView(value: unknown): ToolsViewMode {
  return TOOLS_VIEWS.includes(value as ToolsViewMode) ? (value as ToolsViewMode) : 'compact'
}

/** Read a localStorage value, `null` when unavailable. Also used by `default-agent.ts`. */
export function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Write a localStorage value, ignoring storage failures. Also used by `default-agent.ts`. */
export function writeStored(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch {
    /* ignore */
  }
}

/**
 * Settings for a conversation: its own metadata first (a chat remembers what it was used with),
 * then the last choice made anywhere, then the defaults (thinking on, medium, compact tools view).
 */
export function resolveComposerSettings(metadata: Record<string, unknown> | undefined): ComposerSettings {
  const storedThinking = readStored(STORAGE_KEYS.thinkingEnabled)
  const metaThinking = metadata?.[METADATA_KEYS.thinkingEnabled]
  const metaModel = metadata?.[METADATA_KEYS.model]
  return {
    model: typeof metaModel === 'string' && metaModel ? metaModel : (readStored(STORAGE_KEYS.model) ?? null),
    thinkingEnabled:
      typeof metaThinking === 'boolean' ? metaThinking : storedThinking === null ? true : storedThinking === '1',
    effort: parseEffort(metadata?.[METADATA_KEYS.effort] ?? readStored(STORAGE_KEYS.effort)),
    toolsView: parseToolsView(readStored(STORAGE_KEYS.toolsView)),
    // Only the chat's own metadata decides: anything but 'plan' is the normal chat.
    agentMode: metadata?.[METADATA_KEYS.agentMode] === 'plan' ? 'plan' : 'normal',
  }
}

/**
 * Model for a request made outside a chat turn: the one last chosen when it is available, else the runtime's
 * current one, else the first. `null` when the list is empty.
 */
export function pickModel(models: ModelOption[], lastChosen: string | null): ModelOption | null {
  return models.find((m) => m.slug === lastChosen) ?? models.find((m) => m.is_default) ?? models[0] ?? null
}

/** Remember a settings change as "the last choice" for new chats. */
export function rememberComposerSettings(next: Partial<ComposerSettings>): void {
  if (next.thinkingEnabled !== undefined) writeStored(STORAGE_KEYS.thinkingEnabled, next.thinkingEnabled ? '1' : '0')
  if (next.effort !== undefined) writeStored(STORAGE_KEYS.effort, next.effort)
  if (next.toolsView !== undefined) writeStored(STORAGE_KEYS.toolsView, next.toolsView)
  if (next.model !== undefined) writeStored(STORAGE_KEYS.model, next.model ?? '')
}

/** Largest image the composer accepts (it travels base64 through the pi pipe). */
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024

/** Whether an image can be attached: pi takes images inline (base64) and stores them as chat uploads too. */
export function isAttachableImage(file: { type: string; size: number }): boolean {
  return /^image\/(png|jpe?g|gif|webp)$/i.test(file.type) && file.size <= MAX_IMAGE_BYTES
}

/**
 * Largest text/code file the composer accepts. Text is not sent inline: it is saved in the chat
 * folder and the agent reads it with pi's `read` tool, which pages through big files. 1 MB is
 * already ~250k tokens, more than most context windows, so a bigger file would only waste a turn
 * (and a wider IPC upload) without ever being read in full.
 */
export const MAX_TEXT_BYTES = 1024 * 1024

/** Extensions read as text even when the browser reports no mime or a wrong one (`.ts` → `video/mp2t`). */
const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'md', 'markdown', 'mdx', 'rst', 'csv', 'tsv', 'log', 'json', 'jsonl', 'yaml', 'yml', 'toml',
  'ini', 'cfg', 'conf', 'env', 'xml', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'svg', 'sql', 'sh', 'bash',
  'zsh', 'ps1', 'bat', 'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'rb', 'rs', 'go', 'java', 'kt', 'swift',
  'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'php', 'lua', 'r', 'pl', 'scala', 'dart', 'vue', 'svelte', 'tex', 'diff',
  'patch', 'gitignore', 'dockerfile', 'makefile',
])

/** Office formats the shell converts to Markdown on upload (the ones of `python/aion_extract/extract_office.py`). */
const OFFICE_EXTENSIONS = new Set(['docx', 'docm', 'xlsx', 'xlsm', 'pptx', 'pptm'])

/** Old Office formats and OpenDocument: `read` cannot open them and nothing converts them. */
const UNREADABLE_EXTENSIONS = new Set(['doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf'])

/** Lowercase extension of a file name (`''` when none; `Makefile` style names count as the extension). */
function extensionOf(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name
  const dot = base.lastIndexOf('.')
  return (dot >= 0 ? base.slice(dot + 1) : base).toLowerCase()
}

/**
 * Whether a file is a document nothing can convert. It gets its own message, which says to save it in a
 * current format, because the user expects it to work.
 */
export function isUnreadableDocument(file: { name: string; type: string }): boolean {
  const extension = extensionOf(file.name)
  if (OFFICE_EXTENSIONS.has(extension)) return false
  return (
    UNREADABLE_EXTENSIONS.has(extension) ||
    /^application\/(msword|rtf|vnd\.(ms-|openxmlformats-|oasis\.opendocument))/i.test(file.type)
  )
}

/** Largest PDF the composer accepts. The shell converts it to Markdown on upload, so the agent reads text, not the PDF. */
export const MAX_PDF_BYTES = 50 * 1024 * 1024

/** Whether a PDF can be attached (mime or extension; the browser sometimes reports no mime). */
export function isAttachablePdf(file: { name: string; type: string; size: number }): boolean {
  return (/^application\/pdf$/i.test(file.type) || extensionOf(file.name) === 'pdf') && file.size <= MAX_PDF_BYTES
}

/** Largest Office document the composer accepts: converted on upload like a PDF, so the same limit. */
export const MAX_OFFICE_BYTES = MAX_PDF_BYTES

/** Whether a Word, Excel or PowerPoint file can be attached. By extension: it is what the converter goes by. */
export function isAttachableOffice(file: { name: string; size: number }): boolean {
  return OFFICE_EXTENSIONS.has(extensionOf(file.name)) && file.size <= MAX_OFFICE_BYTES
}

/** Whether a file can be attached as text for the agent's `read` tool (mime or extension, size capped). */
export function isAttachableText(file: { name: string; type: string; size: number }): boolean {
  // A PDF or Office file is never plain text, whatever mime the browser reports: it has its own rule and size cap.
  const extension = extensionOf(file.name)
  if (file.size > MAX_TEXT_BYTES || isUnreadableDocument(file) || extension === 'pdf' || OFFICE_EXTENSIONS.has(extension)) return false
  return (
    /^text\//i.test(file.type) ||
    /^application\/(json|[\w.+-]*\+json|xml|[\w.+-]*\+xml|x-yaml|yaml|toml|sql|x-sh)$/i.test(file.type) ||
    TEXT_EXTENSIONS.has(extension)
  )
}
