/**
 * Port `models`: models offered by the agent runtime and the reasoning level.
 *
 * Role: feeds the composer's model chip and applies the user's choice. Replaces the vendor
 * `GET /v1/llm-providers` route; the desktop asks pi (`get_available_models`, `set_model`,
 * `set_thinking_level`). The per-chat choice itself is stored in the conversation metadata
 * (`conversations.updateMetadata`); this port only talks to the runtime.
 * Interfaces only: no behaviour here.
 */
import type { ModelOption, ThinkingLevel } from '@/domain/entities'

/** Port `models`. */
export interface ModelsPort {
  /** Models with a configured key; `[]` when the runtime is not running yet. */
  list(): Promise<ModelOption[]>
  /**
   * Make the runtime use a model for the next turns.
   *
   * @param slug `provider/modelId` as returned by {@link ModelsPort.list}
   * @throws when the runtime refuses it (unknown model)
   */
  select(slug: string): Promise<void>
  /** Set the reasoning level for the next turns. */
  setThinkingLevel(level: ThinkingLevel): Promise<void>
}
