/**
 * Pure helpers of the "Remote" models tab (kept apart from the components so React Fast Refresh
 * only sees components in `RemoteTab.tsx` / `RemoteConnectionDialog.tsx`, and so they can be
 * unit-tested): per-type defaults, display-name guessing and form validation.
 *
 * The rules mirror `src-tauri/src/models/remote.rs`, which re-validates everything: this module
 * only decides what the form shows and when its buttons are enabled.
 */
import { errorCode, type RemoteConnection, type RemoteKind, type RemoteModel } from '../../backend/models/api'
import type { useT } from '@/i18n/use-t'

/** The four connection types, in the order the form lists them. */
export const REMOTE_KINDS: RemoteKind[] = ['openai', 'anthropic', 'gemini', 'openai_compatible']

/** Display label of each type (product names, not translated). */
export const KIND_LABEL: Record<RemoteKind, string> = {
  openai: 'OpenAI',
  anthropic: 'Anthropic (Claude)',
  gemini: 'Google Gemini',
  openai_compatible: 'OpenAI-Compatible',
}

/** Address the shell uses when none is typed; shown as the field's placeholder. Compatible has none. */
export const DEFAULT_URL: Record<RemoteKind, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  openai_compatible: 'http://192.168.1.10:8000/v1',
}

/** Only OpenAI-compatible servers need an address: the official providers have a fixed one. */
export const needsBaseUrl = (kind: RemoteKind): boolean => kind === 'openai_compatible'

/** Servers of the company network often need no key; the shell still stores any value for pi. */
export const keyIsOptionalForTest = (kind: RemoteKind): boolean => kind === 'openai_compatible'

/** Token counts as the user reads them: 262144 → "262K", 800 → "800". */
export function formatTokens(n: number): string {
  return n >= 1000 ? `${Math.round(n / 1000)}K` : String(n)
}

/**
 * A readable name for a model id when the provider gives none: `gpt-4o-mini` → "GPT 4o Mini",
 * `claude-sonnet-4-5` → "Claude Sonnet 4 5". Path-like ids (`org/model`) keep only the last part.
 */
export function formatModelDisplayName(id: string): string {
  const last = id.split('/').pop() ?? id
  return last
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((w) => (/^(gpt|llm|ai)$/i.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ')
}

/** The name suggested for a model: the provider's own when it has one, else a guess from the id. */
export const suggestName = (m: Pick<RemoteModel, 'id' | 'display_name'>): string =>
  m.display_name?.trim() || formatModelDisplayName(m.id)

/** The advanced parameters of a model: what the form pre-fills so the user rarely has to touch them. */
export interface ModelParams {
  context_window: number | null
  max_output_tokens: number | null
  reasoning: boolean
  vision: boolean
}

/**
 * Best guess of a model's parameters from its id, for what the provider's model list does not
 * say (OpenAI's list has no limits at all). Rules are family-based and deliberately conservative:
 * an unknown id gets no limits (pi then uses its defaults) and no capabilities.
 */
export function inferParams(kind: RemoteKind, id: string): ModelParams {
  const m = id.toLowerCase()
  const none: ModelParams = { context_window: null, max_output_tokens: null, reasoning: false, vision: false }
  if (kind === 'openai' || kind === 'openai_compatible') {
    // A compatible server names models freely, so the id says nothing about its limits: they stay
    // empty and the form says so, instead of showing made-up numbers as if the model had declared them.
    if (kind === 'openai_compatible') return none
    if (/^gpt-5/.test(m)) return { context_window: 400_000, max_output_tokens: 32_768, reasoning: true, vision: true }
    if (/^gpt-4\.1/.test(m)) return { context_window: 1_000_000, max_output_tokens: 32_768, reasoning: false, vision: true }
    if (/^o\d/.test(m)) return { context_window: 200_000, max_output_tokens: 32_768, reasoning: true, vision: !/^o1-(mini|preview)/.test(m) }
    if (/^gpt-4o/.test(m)) return { context_window: 128_000, max_output_tokens: 16_384, reasoning: false, vision: true }
    return none
  }
  if (kind === 'anthropic') {
    // Every current Claude model takes images; extended thinking arrived with the 3.7 / 4 families.
    const thinking = /claude-(3-7|(opus|sonnet|haiku)-4|[a-z]+-[5-9])/.test(m)
    return { context_window: 200_000, max_output_tokens: 32_768, reasoning: thinking, vision: true }
  }
  // Gemini: 1M-token context, multimodal; the 2.5+ family thinks.
  return { context_window: 1_048_576, max_output_tokens: 32_768, reasoning: /gemini-(2\.5|[3-9])/.test(m), vision: true }
}

/** Parameters to pre-fill: what the provider reported, completed by [`inferParams`] where it said nothing. */
export function resolveParams(kind: RemoteKind, id: string, found?: RemoteModel | null): ModelParams {
  const guess = inferParams(kind, id)
  if (!found) return guess
  return {
    context_window: found.context_window ?? guess.context_window,
    max_output_tokens: found.max_output_tokens ?? guess.max_output_tokens,
    reasoning: found.reasoning || guess.reasoning,
    vision: found.vision || guess.vision,
  }
}

/** Context pi assumes for a model without one; older versions of the form also stored it as a default. */
export const FALLBACK_CONTEXT = 128_000

/** Longest answer pi assumes for a model without a limit; older versions of the form also stored it as a default. */
export const FALLBACK_OUTPUT = 16_384

/** The context to use: the one typed, never above what the model declares; the model's own when none is typed. */
export function limitContext(typed: number | null, declared: number | null): number | null {
  return typed && declared ? Math.min(typed, declared) : typed ?? declared
}

/**
 * Whether the user chose the context of a saved connection, so a new test must not replace it. False
 * when it is the model's own, and for the 128K that older versions filled in without knowing the model.
 */
export function isChosenContext(c: Pick<RemoteConnection, 'context_window' | 'model_context'>): boolean {
  if (!c.context_window) return false
  return c.context_window !== (c.model_context ?? FALLBACK_CONTEXT)
}

/** The same for the longest answer: false for none, and for the 16K older versions filled in without knowing the model. */
export function isChosenOutput(c: Pick<RemoteConnection, 'max_output_tokens' | 'model_context'>): boolean {
  return c.max_output_tokens !== null && !(c.model_context === null && c.max_output_tokens === FALLBACK_OUTPUT)
}

/** What the form must hold before it can be saved or tested. */
export interface FormState {
  kind: RemoteKind
  baseUrl: string
  apiKey: string
  modelId: string
  displayName: string
  /** Editing, or an old key is waiting: an empty key field keeps the stored one. */
  keyAlreadyStored: boolean
}

/** Whether "Test connection" can run: a key unless the type allows none or one is stored, and an address when needed. */
export function canTest(f: FormState): boolean {
  if (needsBaseUrl(f.kind) && !f.baseUrl.trim()) return false
  return f.apiKey.trim() !== '' || f.keyAlreadyStored || keyIsOptionalForTest(f.kind)
}

/** Whether "Save" can run: a testable form, a model and a name. A new connection always needs some key value. */
export function canSave(f: FormState): boolean {
  const hasKey = f.apiKey.trim() !== '' || f.keyAlreadyStored
  return canTest(f) && hasKey && f.modelId.trim() !== '' && f.displayName.trim() !== ''
}

/** Parses a numeric field: empty or invalid means "unset" (null), anything else is rounded and must be positive. */
export function parseTokens(v: string): number | null {
  const n = Number(v)
  return v.trim() === '' || !Number.isFinite(n) || n <= 0 ? null : Math.round(n)
}

/** Error codes the shell returns (`code: text`) that have their own translated message. */
const KNOWN_ERRORS = new Set(['invalid_url', 'unreachable', 'unauthorized', 'bad_response', 'no_models', 'missing_key', 'invalid_key', 'invalid_input'])

/** Translated message for a shell error, keeping the technical detail for the unknown ones. */
export function remoteErrorText(err: unknown, t: ReturnType<typeof useT>): string {
  const { code, text } = errorCode(err)
  return KNOWN_ERRORS.has(code) ? t(`desktop.models.remote.err.${code}`, { detail: text }) : text
}
