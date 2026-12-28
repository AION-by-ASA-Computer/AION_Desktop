/**
 * State of the Models screen: one hook that loads everything the screen shows and keeps it
 * current through the shell's events.
 *
 * Role: single source of truth for hardware, catalog, ready list, engine, runtime status, live
 * resources and downloads. Data arrives by events (`models://runtime`, `models://download`,
 * `models://resources`), not by polling per component; the shell only samples resources while
 * this hook asks it to (`watchResources(true)` on mount, `false` on unmount).
 * Used by: ModelsSection and the tabs under it.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  modelsApi,
  type CatalogEntry,
  type DownloadProgress,
  type EngineInfo,
  type Hardware,
  type LiveResources,
  type ReadyModel,
  type RuntimeStatus,
} from '../../backend/models/api'

export interface ModelsData {
  hardware: Hardware | null
  catalog: CatalogEntry[] | null
  ready: ReadyModel[] | null
  engine: EngineInfo | null
  runtime: RuntimeStatus | null
  resources: LiveResources | null
  /** Live download progress keyed by `model/quant`. */
  downloads: Record<string, DownloadProgress>
  error: string | null
  /** Reloads catalog and ready list (after a download, delete, add or remove). */
  reload: () => void
  /** Re-detects the hardware, then reloads. */
  redetect: () => void
  /** Re-reads where the engine is (after an installation). */
  refreshEngine: () => void
}

/** Minimum time between two reloads of the ready list triggered by resource ticks. */
const READY_REFRESH_MS = 6000

export function useModels(): ModelsData {
  const [hardware, setHardware] = useState<Hardware | null>(null)
  const [catalog, setCatalog] = useState<CatalogEntry[] | null>(null)
  const [ready, setReady] = useState<ReadyModel[] | null>(null)
  const [engine, setEngine] = useState<EngineInfo | null>(null)
  const [runtime, setRuntime] = useState<RuntimeStatus | null>(null)
  const [resources, setResources] = useState<LiveResources | null>(null)
  const [downloads, setDownloads] = useState<Record<string, DownloadProgress>>({})
  const [error, setError] = useState<string | null>(null)
  const lastReady = useRef(0)

  const fail = (e: unknown) => setError(String(e instanceof Error ? e.message : e))

  const reloadReady = useCallback(() => {
    lastReady.current = Date.now()
    modelsApi.ready().then(setReady).catch(fail)
  }, [])

  const reload = useCallback(() => {
    modelsApi.catalog().then(setCatalog).catch(fail)
    reloadReady()
  }, [reloadReady])

  const redetect = useCallback(() => {
    modelsApi.hardware(true).then(setHardware).then(reload).catch(fail)
  }, [reload])

  useEffect(() => {
    modelsApi.hardware().then(setHardware).catch(fail)
    modelsApi.engine().then(setEngine).catch(fail)
    modelsApi.runtimeStatus().then(setRuntime).catch(fail)
    modelsApi.resources().then(setResources).catch(() => undefined)
    modelsApi
      .downloadStatus()
      .then((list) => setDownloads(Object.fromEntries(list.map((p) => [`${p.model_id}/${p.quant_id}`, p]))))
      .catch(() => undefined)
    reload()
    void modelsApi.watchResources(true).catch(() => undefined)

    const unlisten: Array<() => void> = []
    let cancelled = false
    const keep = (p: Promise<() => void>) => void p.then((u) => (cancelled ? u() : unlisten.push(u)))
    keep(
      modelsApi.onRuntime((s) => {
        setRuntime(s)
        // The ready list shows which model is running and the free-memory check: refresh it.
        reloadReady()
      }),
    )
    keep(
      modelsApi.onDownload((p) => {
        setDownloads((prev) => ({ ...prev, [`${p.model_id}/${p.quant_id}`]: p }))
        if (p.state === 'done' || p.state === 'cancelled') reload()
      }),
    )
    keep(
      modelsApi.onResources((r) => {
        setResources(r)
        // Free memory changed: refresh the launch checks, but not on every 2 s tick.
        if (Date.now() - lastReady.current > READY_REFRESH_MS) reloadReady()
      }),
    )
    return () => {
      cancelled = true
      unlisten.forEach((u) => u())
      void modelsApi.watchResources(false).catch(() => undefined)
    }
  }, [reload, reloadReady])

  const refreshEngine = useCallback(() => {
    modelsApi.engine().then(setEngine).catch(fail)
  }, [])

  return { hardware, catalog, ready, engine, runtime, resources, downloads, error, reload, redetect, refreshEngine }
}
