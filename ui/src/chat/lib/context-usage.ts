/**
 * Pure logic of the context meter: what a reading means for the model the chat is about to use.
 *
 * Role: a reading (`ContextBudgetState`) comes from pi with the window of the model that answered. The
 * user may since have picked another model, with another limit, so the figures shown are worked out here
 * against the model selected now. Also owns where the last reading is kept: the chat's metadata, so it
 * is there when the chat is reopened and goes away with the chat.
 * Used by: `ContextMeter`, `ChatView` (stored reading), `data/adapters/pi/chat.ts` (stores it).
 */
import type { ContextBudgetPart, ContextBudgetState } from '@/domain/sse/types'

/** Key of the conversation metadata holding the last reading. */
export const CONTEXT_METADATA_KEY = 'context_usage'

/** Shares of the limit at which the meter starts to warn, and at which it says the context is almost full. */
const FILLING_FROM = 0.8
const FULL_FROM = 0.95

/** How close the chat is to having its older messages summarized. */
export type ContextTier = 'ok' | 'filling' | 'full'

export type ContextView = {
  used: number
  window: number
  /** Tokens at which older messages get summarized; null when the window is too small to tell. */
  limit: number | null
  /** Share of the window in use, 0-100. */
  percent: number
  tier: ContextTier
  free: number
  parts: ContextBudgetPart[]
}

/**
 * The reading stored with a chat, or null when there is none or it has another shape (written by a
 * different version of the app): the meter then waits for the next answer.
 */
export function storedContext(metadata: Record<string, unknown> | undefined): ContextBudgetState | null {
  const raw = metadata?.[CONTEXT_METADATA_KEY] as Partial<ContextBudgetState> | null | undefined
  if (!raw || typeof raw.total !== 'number' || typeof raw.trigger !== 'number' || !raw.maxPrompt) return null
  if (!Array.isArray(raw.parts) || !raw.parts.every((p) => typeof p?.tokens === 'number' && Array.isArray(p.items))) return null
  return raw as ContextBudgetState
}

/**
 * What to show for a reading.
 *
 * @param modelWindow window of the model selected now; absent while the models load or when it is not
 *   known (a stopped local model): the window of the reading is used
 */
export function contextView(budget: ContextBudgetState, modelWindow?: number): ContextView {
  const window = modelWindow || budget.maxPrompt
  // The tokens kept free do not depend on the model, so the threshold moves with the window.
  const reserve = budget.maxPrompt - budget.trigger
  const limit = budget.trigger > 0 && window > reserve ? window - reserve : null
  const filled = budget.total / (limit ?? window)
  return {
    used: budget.total,
    window,
    limit,
    percent: Math.min(100, (budget.total / window) * 100),
    tier: filled >= FULL_FROM ? 'full' : filled >= FILLING_FROM ? 'filling' : 'ok',
    free: Math.max(0, window - budget.total),
    parts: budget.parts,
  }
}

/** `42300` → `42,3k`, `1048576` → `1M`; below a thousand the number itself. */
export function formatTokens(tokens: number, locale: string): string {
  const short = (n: number, digits: number) => n.toLocaleString(locale, { maximumFractionDigits: digits })
  // 999 950 and above would round to "1000k".
  if (tokens >= 999_950) return `${short(tokens / 1_000_000, 1)}M`
  if (tokens >= 1000) return `${short(tokens / 1000, tokens < 99_950 ? 1 : 0)}k`
  return short(tokens, 0)
}

/** `21`, `<1` for something that would round to zero, `0` only for nothing. */
export function formatPercent(percent: number): string {
  if (percent > 0 && percent < 1) return '<1'
  return String(Math.round(percent))
}
