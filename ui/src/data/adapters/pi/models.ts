/**
 * `models` port implemented on pi: model list, model selection and reasoning level.
 *
 * Role: pi knows which provider keys are configured, so it is the source of the model list shown in
 * the composer chip. Replaces the legacy `GET /v1/llm-providers` route. Used by the app composition
 * root and by the pi chat adapter (`chat.ts`) to apply the model/reasoning picked for a turn.
 */
import type { ModelOption, ThinkingLevel } from '@/domain/entities'
import type { ModelsPort } from '@/data/models'
import type { PiTransport } from './transport'

/** The parts of pi's model object we read (docs: rpc-commands.md "Model object"). */
interface PiModel {
  id: string
  provider: string
  name?: string
  contextWindow?: number
}

/** Label of the connection types the shell registers as `aion-remote-<tag>-<id>` providers (`models/remote.rs`). */
const REMOTE_LABEL: Record<string, string> = { openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Google Gemini', compat: 'OpenAI-Compatible' }

/** What the picker shows under a model: the connection type for remote models, else the provider id. */
export function providerLabel(provider: string): string {
  const m = /^aion-remote-([a-z]+)-[a-z0-9]{8}$/.exec(provider)
  return (m && REMOTE_LABEL[m[1]]) || provider
}

/**
 * True for the providers AION itself configures: the engine started from the Hub (`aion-local`) and
 * the remote connections of the Models screen (`aion-remote-<tag>-<id>`). Anything else pi lists
 * (hand-made `models.json` entries, built-in providers unlocked by a stray key) is not offered.
 */
export function isAionProvider(provider: string): boolean {
  return provider === 'aion-local' || /^aion-remote-[a-z]+-[a-z0-9]{8}$/.test(provider)
}

/** Wire id of a model: `provider/id` keeps same-named models of two providers apart. */
export const slugOf = (m: PiModel): string => `${m.provider}/${m.id}`

/** Create the `models` port on top of a pi transport. */
export function createPiModels(client: Pick<PiTransport, 'request'>): ModelsPort {
  return {
    async list() {
      try {
        const [list, state] = await Promise.all([
          client.request<{ models?: PiModel[] }>({ type: 'get_available_models' }),
          client.request<{ model?: PiModel }>({ type: 'get_state' }),
        ])
        // A default outside AION's providers is never flagged (it is not in the list).
        const current = state.model && isAionProvider(state.model.provider) ? slugOf(state.model) : null
        return (list.models ?? []).filter((m) => isAionProvider(m.provider)).map(
          (m): ModelOption => ({
            slug: slugOf(m),
            display_name: m.name || m.id,
            description: providerLabel(m.provider),
            is_default: slugOf(m) === current,
            enabled: true,
            ...(m.contextWindow ? { context_window: m.contextWindow } : {}),
          }),
        )
      } catch {
        // pi not running (yet): an empty list makes the composer show "no model".
        return []
      }
    },

    async select(slug) {
      const cut = slug.indexOf('/')
      if (cut < 0) throw new Error(`Invalid model slug "${slug}" (expected provider/modelId)`)
      await client.request({ type: 'set_model', provider: slug.slice(0, cut), modelId: slug.slice(cut + 1) })
    },

    async setThinkingLevel(level: ThinkingLevel) {
      await client.request({ type: 'set_thinking_level', level })
    },
  }
}
