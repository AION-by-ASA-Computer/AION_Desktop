/**
 * Typed client for the Tauri commands of the local-models feature (`src-tauri/src/models`).
 *
 * Role: the only module that calls `invoke('models_*')` and listens to `models://download`.
 * The WebView sends only ids; the shell resolves URLs, paths and hashes from its embedded
 * catalog. Types mirror the Rust structs (snake_case, as serialized by serde).
 * Used by: screens/Models.tsx.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'

export type Backend = 'metal' | 'cuda' | 'vulkan' | 'cpu'

export interface Gpu {
  name: string
  backend: Backend
  /** Apple Silicon: shares the system RAM pool, no separate VRAM. */
  unified: boolean
  vram_total_bytes: number | null
  vram_free_bytes: number | null
  bandwidth_gbps: number | null
  bandwidth_approx: boolean
}

export interface Hardware {
  os: string
  arch: string
  cpu_name: string
  physical_cores: number | null
  ram_total_bytes: number
  ram_available_bytes: number
  gpus: Gpu[]
  backend: Backend
  disk_free_bytes: number
  models_dir: string
  finetune: { eligible: boolean; code: string }
  /** Codes of things that could not be detected (explained in the UI). */
  warnings: string[]
}

export type Fit = 'good' | 'slow' | 'not_suitable'
export type Placement = 'gpu' | 'unified' | 'hybrid' | 'cpu'

export interface QuantAssessment {
  quant_id: string
  size_bytes: number
  fits: boolean
  blocked_by: 'memory' | 'disk' | null
  placement: Placement | null
  context_tokens: number | null
  memory_needed_bytes: number | null
  est_tokens_per_s: number | null
  speed_approximate: boolean
  installed: boolean
}

export interface CatalogEntry {
  id: string
  name: string
  developer: string
  license: { id: string; requires_acceptance: boolean }
  total_params_b: number
  active_params_b: number
  capabilities: string[]
  tool_tested: boolean
  recommendation: {
    model_id: string
    fit: Fit
    chosen_quant: string | null
    quants: QuantAssessment[]
  }
}

export type DownloadState = 'downloading' | 'paused' | 'verifying' | 'done' | 'failed' | 'cancelled'

export interface DownloadProgress {
  model_id: string
  quant_id: string
  state: DownloadState
  downloaded_bytes: number
  total_bytes: number
  error: string | null
}

export const modelsApi = {
  hardware: (refresh = false) => invoke<Hardware>('models_hardware', { refresh }),
  catalog: () => invoke<CatalogEntry[]>('models_catalog'),
  downloadStart: (modelId: string, quantId: string, acceptLicense: boolean) =>
    invoke<void>('models_download_start', { modelId, quantId, acceptLicense }),
  downloadPause: (modelId: string, quantId: string) =>
    invoke<void>('models_download_pause', { modelId, quantId }),
  downloadCancel: (modelId: string, quantId: string) =>
    invoke<void>('models_download_cancel', { modelId, quantId }),
  downloadStatus: () => invoke<DownloadProgress[]>('models_download_status'),
  remove: (modelId: string, quantId: string) => invoke<void>('models_delete', { modelId, quantId }),
  /** Subscribe to live download progress; returns the unsubscribe function. */
  onDownload: (cb: (p: DownloadProgress) => void): Promise<UnlistenFn> =>
    listen<DownloadProgress>('models://download', ({ payload }) => cb(payload)),
}

/** Human-readable size with binary units: 5368709120 -> "5.0 GB". */
export function formatBytes(bytes: number): string {
  const gib = bytes / 1024 ** 3
  if (gib >= 1) return `${gib.toFixed(gib >= 10 ? 0 : 1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** Context length for display: 32768 -> "32K". */
export function formatContext(tokens: number): string {
  return `${Math.round(tokens / 1024)}K`
}
