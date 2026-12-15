/**
 * Which small "drafter" model suits a given main model for speculative decoding.
 *
 * Role: llama.cpp's draft-model speculation only works when the drafter shares the main model's
 * tokenizer/vocabulary, i.e. it comes from the same model family. This module holds the curated
 * family -> drafter table (Hugging Face GGUF repositories that exist, are not gated and are small)
 * and the pure functions that match a model to a family. The dialog uses it to offer a one-click
 * "download a compatible drafter" and to mark installed models that are compatible.
 * Used by: AdvancedDialog. Pure and side-effect free, so it is unit-tested.
 */

/** A drafter the app can fetch: a Hugging Face GGUF repository and the quantization to take. */
export interface DrafterSuggestion {
  /** Family label, shown to the user (e.g. "Qwen3"). */
  family: string
  /** Hugging Face repository holding the drafter GGUF. */
  repo: string
  /** Quantization to download: Q8_0, because a tiny drafter loses little and gains speed from precision. */
  quant: string
  /** Human name of the drafter. */
  name: string
}

/** One family: how to recognise its models and which drafter to use. */
interface Rule extends DrafterSuggestion {
  /** Matches the lower-cased `model_id + " " + name` of a main model of this family. */
  match: RegExp
}

/**
 * Order matters: the first match wins. Patterns avoid sibling families that share a prefix
 * (Qwen3 vs Qwen2.5) because their vocabularies differ and the speculation would be rejected.
 */
const RULES: Rule[] = [
  { family: 'Qwen3', match: /qwen[-_ ]?3(?![\d.])/, repo: 'unsloth/Qwen3-0.6B-GGUF', quant: 'Q8_0', name: 'Qwen3 0.6B' },
  { family: 'Qwen2.5', match: /qwen[-_ ]?2\.5/, repo: 'Qwen/Qwen2.5-0.5B-Instruct-GGUF', quant: 'Q8_0', name: 'Qwen2.5 0.5B Instruct' },
  { family: 'Gemma 3', match: /gemma[-_ ]?3(?![\d.n])/, repo: 'unsloth/gemma-3-270m-it-GGUF', quant: 'Q8_0', name: 'Gemma 3 270M' },
  { family: 'Llama 3', match: /llama[-_ ]?3(\.\d)?/, repo: 'unsloth/Llama-3.2-1B-Instruct-GGUF', quant: 'Q8_0', name: 'Llama 3.2 1B Instruct' },
]

/** Names that already are a drafter-sized model: speculating a tiny model with a tinier one is pointless. */
const TINY = /(0\.5b|0\.6b|270m|\b1b\b|1\.5b)/

const haystack = (m: { model_id: string; name: string }): string => `${m.model_id} ${m.name}`.toLowerCase()

/** The rule a model belongs to, or null when no known family matches. */
function ruleFor(m: { model_id: string; name: string }): Rule | null {
  return RULES.find((r) => r.match.test(haystack(m))) ?? null
}

/**
 * The drafter to offer for `main`, or `null` when its family is unknown or it is already tiny.
 * (Unknown families are not guessed: a wrong drafter would be refused or slow the model down.)
 */
export function suggestDrafter(main: { model_id: string; name: string }): DrafterSuggestion | null {
  if (TINY.test(haystack(main))) return null
  const r = ruleFor(main)
  if (!r) return null
  const { match: _match, ...suggestion } = r
  return suggestion
}

/** True when `candidate` is in the same family as `main` (so its vocabulary is compatible). */
export function sameFamily(main: { model_id: string; name: string }, candidate: { model_id: string; name: string }): boolean {
  const a = ruleFor(main)
  return a !== null && a === ruleFor(candidate)
}
