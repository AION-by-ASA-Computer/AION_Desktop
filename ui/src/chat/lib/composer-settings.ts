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
import type { ThinkingLevel } from '@/domain/entities'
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

/** Read a localStorage value, `null` when unavailable. */
function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

/** Write a localStorage value, ignoring storage failures. */
function writeStored(key: string, value: string): void {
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
  }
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

/** Whether a file can be attached: pi takes images inline, nothing else without a workspace adapter. */
export function isAttachableImage(file: { type: string; size: number }): boolean {
  return /^image\/(png|jpe?g|gif|webp)$/i.test(file.type) && file.size <= MAX_IMAGE_BYTES
}
