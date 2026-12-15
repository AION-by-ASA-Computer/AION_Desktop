/**
 * Pure helpers that merge the models pi serves with the local models downloaded on this computer,
 * and split them into "local" and "cloud" groups for the composer's model picker.
 *
 * Role: pi only lists models it can reach right now (cloud providers with a key, plus the one local
 * model that is running). A downloaded local model that is stopped is invisible to pi, so the picker
 * also reads AION's own list of ready models and offers them as "start and use". Used by
 * `useChatModels` and by the composer's "+" menu; side-effect free so it is unit-tested.
 */
import type { ModelOption } from '@/domain/entities'

/** The part of a ready local model (Rust `ReadyModel`) the picker needs. */
export interface ReadyLocal {
  model_id: string
  quant_id: string
  name: string
  engine_installed: boolean
  launchable: boolean
  running: boolean
}

/**
 * True when a pi provider id stands for a model served from this computer: pi's llama.cpp provider
 * and the `aion-*` providers AION writes for oMLX/Strata (`aion-local`) and for Ollama/LM Studio.
 */
export function isLocalProvider(provider: string): boolean {
  const p = provider.toLowerCase()
  return p.startsWith('llama') || p.startsWith('aion-')
}

/** Slug used for a downloaded-but-stopped local model; never sent to pi (it is started first). */
export const localSlug = (r: Pick<ReadyLocal, 'model_id' | 'quant_id'>): string => `local:${r.model_id}/${r.quant_id}`

/** The part of the engine's runtime status the picker needs (`RuntimeStatus` of the models API). */
export interface RuntimeLite {
  state: string
  model_id: string | null
}

/** Providers of the engine AION itself starts (llama.cpp, or oMLX/Strata through `aion-local`). */
const isOwnEngine = (provider: string): boolean => provider.toLowerCase().startsWith('llama') || provider === 'aion-local'

/**
 * Tag pi's models as local or cloud and merge them with the downloaded local models, one row per
 * model, with the true running state.
 *
 * "Running" comes from the engine's own runtime status, never from pi's list: pi can list a model
 * whose server is gone (stale `models.json`). So a pi entry of AION's own engine is kept only while
 * that engine is ready, and then it is THE running model (pi serves it under a technical id, the
 * downloaded list under the catalog name: they are shown once, with the catalog name). Entries of
 * Ollama / LM Studio are external servers AION does not start: listed as local without a state.
 *
 * @param piModels what pi reports (`ModelsPort.list`)
 * @param ready AION's downloaded local models; empty when the models backend is unavailable
 * @param runtime status of the engine AION started; `null` when unknown
 * @returns pi's cloud models, then every local model exactly once
 */
export function mergeModels(piModels: ModelOption[], ready: ReadyLocal[], runtime: RuntimeLite | null = null): ModelOption[] {
  const engineReady = runtime?.state === 'ready'
  const runningId = engineReady ? runtime.model_id : null
  const byId = new Map(ready.map((r) => [r.model_id, r]))
  const out: ModelOption[] = []
  let piServesRunning = false

  for (const m of piModels) {
    if (!isLocalProvider(m.description)) {
      out.push({ ...m, kind: 'cloud' })
    } else if (!isOwnEngine(m.description)) {
      out.push({ ...m, kind: 'local' })
    } else if (engineReady) {
      const r = runningId ? byId.get(runningId) : undefined
      piServesRunning = true
      out.push({ ...m, kind: 'local', running: true, display_name: r?.name ?? m.display_name })
    }
    // else: own-engine entry while no engine is ready = stale, not offered.
  }

  for (const r of ready) {
    const isRunning = engineReady && r.model_id === runningId
    if (isRunning && piServesRunning) continue // already shown through pi's entry
    out.push({
      slug: localSlug(r),
      display_name: r.name,
      description: 'local',
      is_default: false,
      kind: 'local',
      running: isRunning,
      localStart: { modelId: r.model_id, quantId: r.quant_id },
      // A missing engine or an unlaunchable family cannot be started from here: show why.
      enabled: r.engine_installed && r.launchable,
      unavailableReason: !r.engine_installed ? 'engine_missing' : !r.launchable ? 'not_launchable' : undefined,
    })
  }
  return out
}

/** Split a merged list into the two groups shown in the picker (running local models first). */
export function groupByWhere(models: ModelOption[]): { local: ModelOption[]; cloud: ModelOption[] } {
  return {
    local: models.filter((m) => m.kind === 'local').sort((a, b) => Number(!!b.running) - Number(!!a.running)),
    cloud: models.filter((m) => m.kind !== 'local'),
  }
}
