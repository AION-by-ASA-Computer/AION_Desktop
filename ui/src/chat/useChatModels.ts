/**
 * Hook that feeds the composer's model picker with every model the user can chat with: cloud models
 * (provider API, from pi), the local model already running, and downloaded local models that are
 * stopped.
 *
 * Role: picking a stopped local model starts its engine through the Models backend, waits until it
 * is ready, and then waits for pi to restart (the shell restarts pi when a local server appears, so
 * pi can see it) before handing back the pi slug to use. Used by `ChatView`.
 */
import { piStatus } from '@/data/adapters/pi/shell'
import { useCallback, useEffect, useRef, useState } from 'react'
import { errorCode, inTauri, modelsApi, type RuntimeStatus } from '@/backend/models/api'
import { mergeModels, isLocalProvider } from '@/chat/lib/model-groups'
import type { ModelsPort } from '@/data/models'
import type { ModelOption } from '@/domain/entities'

/** How long to wait for pi to list the local model after the engine is ready. */
const PI_SYNC_TIMEOUT_MS = 20_000
/** An engine may load a large model for minutes (runtime.rs allows 5; Strata longer). */
const START_TIMEOUT_MS = 10 * 60_000

/** Downloaded local models, or `[]` outside the desktop shell / when the backend fails. */
async function readyLocals() {
  if (!inTauri) return []
  try {
    return await modelsApi.ready()
  } catch {
    return []
  }
}

/** Resolve when the engine reports `ready` for `modelId`; reject on failure or stop. */
function waitForReady(modelId: string): Promise<void> {
  return new Promise((resolve, reject) => {
    let unlisten: (() => void) | null = null
    const done = (fn: () => void) => {
      clearTimeout(timer)
      unlisten?.()
      fn()
    }
    const onStatus = (s: RuntimeStatus) => {
      if (s.model_id !== modelId && s.state !== 'failed') return
      if (s.state === 'ready') done(resolve)
      else if (s.state === 'failed') done(() => reject(new Error(s.error ?? 'failed')))
    }
    const timer = setTimeout(() => done(() => reject(new Error('timeout'))), START_TIMEOUT_MS)
    void modelsApi.onRuntime(onStatus).then((u) => {
      unlisten = u
    })
    // The event may have fired before we subscribed.
    void modelsApi.runtimeStatus().then(onStatus).catch(() => {})
  })
}

export interface ChatModels {
  models: ModelOption[]
  loading: boolean
  /** Slug of the local model being started, or null. */
  startingSlug: string | null
  /** Why pi (the agent) is not running, or null when it runs / outside the desktop shell. */
  piError: string | null
  /** Last start error (already human-readable), or null. */
  error: string | null
  /**
   * Prepare `option` for use and return the slug to store in the composer settings, or `null` when
   * it could not be started (see `error`). Cloud and running local models resolve immediately.
   */
  choose: (option: ModelOption) => Promise<string | null>
}

/** Load the merged model list once per mounted chat and expose the picker action. */
export function useChatModels(modelsPort: ModelsPort): ChatModels {
  const [models, setModels] = useState<ModelOption[]>([])
  const [loading, setLoading] = useState(true)
  const [startingSlug, setStartingSlug] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [piError, setPiError] = useState<string | null>(null)
  const aliveRef = useRef(true)

  const load = useCallback(async () => {
    const [pi, ready, runtime] = await Promise.all([
      modelsPort.list().catch(() => []),
      readyLocals(),
      inTauri ? modelsApi.runtimeStatus().catch(() => null) : Promise.resolve(null),
    ])
    // Remember why pi is down (e.g. binary missing) so the picker can show it.
    if (inTauri) {
      const st = await piStatus().catch(() => null)
      if (aliveRef.current) setPiError(st && !st.running ? (st.error ?? 'pi is not running') : null)
    }
    const merged = mergeModels(pi, ready, runtime)
    if (aliveRef.current) setModels(merged)
    return merged
  }, [modelsPort])

  useEffect(() => {
    aliveRef.current = true
    void load().finally(() => aliveRef.current && setLoading(false))
    return () => {
      aliveRef.current = false
    }
  }, [load])

  // Keep the picker's running/stopped dots true when the engine starts or stops from anywhere
  // (this picker, the Models screen). pi restarts a moment later, so reload again shortly after.
  useEffect(() => {
    if (!inTauri) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let unlisten: (() => void) | undefined
    let last = ''
    void modelsApi
      .onRuntime((s) => {
        const key = `${s.state}:${s.model_id}`
        if (key === last) return
        last = key
        void load()
        clearTimeout(timer)
        timer = setTimeout(() => void load(), 3000)
      })
      .then((u) => {
        unlisten = u
      })
    return () => {
      clearTimeout(timer)
      unlisten?.()
    }
  }, [load])

  const choose = useCallback(
    async (option: ModelOption): Promise<string | null> => {
      setError(null)
      if (!option.localStart) return option.slug
      setStartingSlug(option.slug)
      try {
        const { modelId, quantId } = option.localStart
        // Already running (or loading) for this model: do not restart the engine.
        const st = await modelsApi.runtimeStatus().catch(() => null)
        const alreadyUp = st && st.model_id === modelId && (st.state === 'ready' || st.state === 'starting')
        if (!alreadyUp) await modelsApi.runtimeStart(modelId, quantId)
        await waitForReady(modelId)
        // Without pi nothing can chat: say so instead of timing out silently.
        if (inTauri) {
          const pi = await piStatus().catch(() => null)
          if (pi && !pi.running) throw new Error(pi.error ?? 'pi is not running')
        }
        // pi restarts (when idle) to see the new server: poll until it lists a local model.
        const deadline = Date.now() + PI_SYNC_TIMEOUT_MS
        while (Date.now() < deadline) {
          const list = await load()
          const live = list.find((m) => !m.localStart && isLocalProvider(m.description))
          if (live) return live.slug
          await new Promise((r) => setTimeout(r, 1000))
        }
        throw new Error('pi_sync')
      } catch (err) {
        setError(errorCode(err).text || String(err))
        return null
      } finally {
        if (aliveRef.current) setStartingSlug(null)
      }
    },
    [load],
  )

  return { models, loading, startingSlug, error, piError, choose }
}
