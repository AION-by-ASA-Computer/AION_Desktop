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
        const current = state.model ? slugOf(state.model) : null
        return (list.models ?? []).map(
          (m): ModelOption => ({
            slug: slugOf(m),
            display_name: m.name || m.id,
            description: m.provider,
            is_default: slugOf(m) === current,
            enabled: true,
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
