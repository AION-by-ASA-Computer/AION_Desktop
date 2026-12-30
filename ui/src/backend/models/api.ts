/**
 * Typed client for the Tauri commands of the local-models feature (`src-tauri/src/models`).
 *
 * Role: the only module that calls `invoke('models_*')` and listens to the `models://*` events.
 * The WebView sends only ids and a few numbers; the shell resolves URLs, paths, hashes and the
 * engine command line from its own catalog. Types mirror the Rust structs (snake_case, as
 * serialized by serde). Outside the Tauri shell (plain browser during UI development) every
 * call is answered by `mock.ts`, so the screens can be designed and checked without the app.
 * Used by: screens/models/*.
 */
import { invoke } from '@tauri-apps/api/core'
import { listen, type UnlistenFn } from '@tauri-apps/api/event'
import { mockInvoke, mockListen } from './mock'

export type Backend = 'metal' | 'cuda' | 'vulkan' | 'cpu'

/** Program that runs a model: AION picks it from what the model needs (see `engines.rs`). */
export type Engine = 'llama_cpp' | 'strata' | 'omlx'
/** Display name of each engine (product names, not translated). */
export const ENGINE_NAME: Record<Engine, string> = { llama_cpp: 'llama.cpp', strata: 'Strata', omlx: 'oMLX' }
/** File format of a model; each engine runs exactly one. */
export type Format = 'gguf' | 'strata' | 'mlx'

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

export interface LiveResources {
  ram_total_bytes: number
  ram_available_bytes: number
  vram_total_bytes: number | null
  vram_free_bytes: number | null
  engine_rss_bytes: number | null
}

export type Fit = 'good' | 'slow' | 'not_suitable'
export type Placement = 'gpu' | 'unified' | 'hybrid' | 'cpu'
export type Level = 'ok' | 'tight' | 'insufficient'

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
  custom: boolean
  arch_estimated: boolean
  /** Engine that runs it. */
  engine: Engine
  quants: { id: string; bits: number; size_bytes: number }[]
  recommendation: {
    model_id: string
    fit: Fit
    chosen_quant: string | null
    quants: QuantAssessment[]
  }
}

export interface ResourceCheck {
  level: Level
  context_tokens: number
  placement: Placement | null
  need_bytes: number
  free_bytes: number
  pool: 'vram' | 'unified' | 'ram'
  suggested_context: number | null
}

export interface ReadyModel {
  model_id: string
  quant_id: string
  name: string
  developer: string
  license: string
  capabilities: string[]
  tool_tested: boolean
  custom: boolean
  arch_estimated: boolean
  /** Engine that runs it, whether it is installed here, and whether AION can launch it. */
  engine: Engine
  engine_installed: boolean
  launchable: boolean
  size_bytes: number
  path: string
  context_options: number[]
  default_context: number
  est_tokens_per_s: number | null
  speed_approximate: boolean
  check: ResourceCheck
  running: boolean
}

export type RunState = 'stopped' | 'starting' | 'ready' | 'stopping' | 'failed'

export interface RuntimeStatus {
  state: RunState
  model_id: string | null
  quant_id: string | null
  port: number | null
  context_tokens: number | null
  pid: number | null
  started_at: number | null
  need_bytes: number | null
  error: string | null
  /** Engine of the running model (null when stopped). */
  engine: Engine | null
}

/** One API key as the list shows it: never the secret. */
export interface ApiKeyInfo {
  id: string
  /** Label chosen by the user, normally the app the key is for. */
  name: string
  /** Masked form to recognise the key by, e.g. `sk-aion-…a1b2`. */
  hint: string
  /** Seconds since the Unix epoch. */
  created_at: number
  /** Last authorised request in this session, seconds since the Unix epoch. */
  last_used_at: number | null
}

/** A key the user has just created: the response that carries the secret. */
export interface CreatedApiKey extends ApiKeyInfo {
  key: string
}

/**
 * The stable local API: a fixed URL and the user's keys, in front of whichever model is running.
 * Contains no secret; a key's value is read on demand with `gatewayKeyReveal`.
 */
export interface GatewayInfo {
  /** `http://127.0.0.1:<port>/v1`, null when nothing is listening. */
  base_url: string | null
  port: number | null
  /** Port the user wants; the one apps are configured with. */
  preferred_port: number
  listen_error: string | null
  /** Model name every app can use, whatever is loaded. */
  alias: string
  /** Real name of the loaded model, null while no model is running. */
  model: string | null
  engine: string | null
  keys: ApiKeyInfo[]
  keys_error: string | null
}

export interface EngineInfo {
  found: boolean
  path: string | null
  runtime_dir: string
  /** Build installed by the app (null when the engine comes from elsewhere or is missing). */
  installed_tag: string | null
  installed_variant: string | null
  /** Build the app would install now. */
  pinned_tag: string
}

/** Engine build that matches this computer, from the pinned release. */
export interface EnginePlan {
  tag: string
  variant: string
  size_bytes: number
}

export type InstallState = 'idle' | 'resolving' | 'downloading' | 'verifying' | 'extracting' | 'done' | 'failed'

export interface InstallProgress {
  state: InstallState
  tag: string
  variant: string | null
  downloaded_bytes: number
  total_bytes: number
  error: string | null
}

/** One engine AION can drive (llama.cpp, Strata, oMLX) and how to get it. */
export interface EngineStatus {
  engine: Engine
  name: string
  supported_here: boolean
  installed: boolean
  path: string | null
  version: string | null
  /** AION installs and updates it itself (llama.cpp only). */
  managed: boolean
  format: Format
  license: string
  install: { url: string; command: string | null } | null
}

/** The kinds of remote connection (`models/remote.rs`). */
export type RemoteKind = 'openai' | 'anthropic' | 'gemini' | 'openai_compatible'

/** One model found when testing a remote connection. */
export interface RemoteModel {
  id: string
  /** Human name when the provider gives one (Anthropic, Gemini). */
  display_name: string | null
  context_window: number | null
  max_output_tokens: number | null
  reasoning: boolean
  vision: boolean
}

/** A saved remote connection (one model). The key is never sent to the UI: only whether one is stored. */
export interface RemoteConnection {
  id: string
  kind: RemoteKind
  display_name: string
  model_id: string
  /** Custom address; null = the kind's default. */
  base_url: string | null
  /** Context pi works with; never above `model_context`. */
  context_window: number | null
  /** Context the server declared for the model at the last test; null when it does not say. */
  model_context: number | null
  max_output_tokens: number | null
  reasoning: boolean
  vision: boolean
  /** Offered in the chat. */
  enabled: boolean
  key_configured: boolean
}

/** Connections plus the keys saved by the old "Manage keys" screen that still wait for a model. */
export interface RemoteStatus {
  connections: RemoteConnection[]
  /** Kinds (`openai`, `anthropic`, `gemini`) with an old key and no connection yet. */
  legacy_keys: string[]
}

/** Answer of a connection test: the address that worked, the latency and the models offered. */
export interface RemoteTest {
  base_url: string
  latency_ms: number
  models: RemoteModel[]
}

/** What the form sends to create (no `id`) or update a connection. `api_key` empty keeps the stored key. */
export interface RemoteSaveInput {
  id: string | null
  kind: RemoteKind
  display_name: string
  model_id: string
  base_url: string | null
  api_key: string | null
  context_window: number | null
  model_context: number | null
  max_output_tokens: number | null
  reasoning: boolean
  vision: boolean
  enabled: boolean
}

/** Engines other than the one AION installs: apps the user already runs. */
export type ExternalKind = 'ollama' | 'lm_studio'

export interface ExternalEngine {
  kind: ExternalKind
  name: string
  base_url: string
  installed: boolean
  running: boolean
  /** Its models are exposed to the chat. */
  connected: boolean
  models: { id: string; size_bytes: number | null }[]
}

/** KV-cache precision: less memory for a longer context, at a small cost in quality. */
export type KvCache = 'f16' | 'q8' | 'q4'
export type Switch = 'auto' | 'on' | 'off'
/** llama.cpp speculative decoding: a cheap guesser proposes tokens the model then verifies. */
export type Speculative = 'none' | 'draft_simple' | 'draft_mtp' | 'draft_dflash2' | 'ngram_mod'
/** Strata's drafter. */
export type Drafting = 'auto' | 'mtp' | 'dflash2' | 'off'
export type Effort = 'off' | 'low' | 'high' | 'xhigh'

/**
 * Per-launch settings from the Advanced dialog. Every field is optional (unset = the engine's own
 * default); the shell validates them against the model's engine and refuses what does not apply.
 * The draft model is a catalog id, never a path.
 */
export interface LaunchOptions {
  parallel?: number
  kv_cache?: KvCache
  flash_attention?: Switch
  gpu_layers?: number
  threads?: number
  speculative?: Speculative
  draft_model?: { model_id: string; quant_id: string }
  draft_max?: number
  drafting?: Drafting
  mtp?: Switch
  effort?: Effort
}

/** What Strata says starting a model would do, asked without downloading or starting anything. */
export interface StrataPlan {
  download_gb: number
  text: string
  warnings: string[]
  drafting: string | null
}

export type SortKey = 'trending' | 'downloads' | 'likes' | 'recent'
/** Family of repositories a listing shows; each is served by a different engine. */
export type Listing = 'gguf' | 'mlx' | 'strata'

/** Fit of a Hugging Face model on this computer, estimated from its metadata. */
export interface Estimate {
  fit: Fit
  quant: string | null
  size_bytes: number | null
  context_tokens: number | null
  tokens_per_s: number | null
  placement: Placement | null
  approximate: boolean
}

export interface HfCard {
  repo: string
  name: string
  developer: string
  downloads: number
  likes: number
  updated: string
  license: string
  gated: boolean
  params_b: number
  active_params_b: number
  moe: boolean
  architecture: string
  context_length: number | null
  capabilities: string[]
  estimate: Estimate
  engine: Engine
  format: Format
  /** False for a GGUF whose architecture the installed llama.cpp cannot load. */
  arch_supported: boolean
  /** The engine exists for this computer and can load the model. */
  runnable_here: boolean
}

export interface BrowsePage {
  items: HfCard[]
  next_cursor: string | null
  scanned: number
}

/** Exact assessment of one repository: real files, header-derived geometry. */
export interface HfAssessment {
  entry: CatalogEntry
  files: { quant_id: string; path: string }[]
  gated: boolean
  engine: Engine
  arch_supported: boolean
  /** `general.architecture` of a GGUF, to explain an unsupported model. */
  architecture: string | null
  runnable_here: boolean
  /** AION knows how to launch it (false for a Strata family it has no recipe for). */
  launchable: boolean
}

export interface Benchmark {
  generation_tokens_per_s: number
  prompt_tokens_per_s: number
  generated_tokens: number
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

export interface HfHit {
  id: string
  downloads: number
  likes: number
}

export interface HfFile {
  path: string
  size_bytes: number
  sha256: string
  quant: string
  sharded: boolean
}

export interface HfRepo {
  repo: string
  revision: string
  license: string
  gated: boolean
  files: HfFile[]
  engine: Engine
  arch_supported: boolean
  gguf_arch: string | null
  params_b: number
}

/** True inside the Tauri shell; false in a plain browser (UI development), where mocks answer. */
export const inTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

function call<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return inTauri ? invoke<T>(cmd, args) : (mockInvoke(cmd, args) as Promise<T>)
}

function on<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  return inTauri ? listen<T>(event, ({ payload }) => cb(payload)) : mockListen<T>(event, cb)
}

export const modelsApi = {
  hardware: (refresh = false) => call<Hardware>('models_hardware', { refresh }),
  catalog: () => call<CatalogEntry[]>('models_catalog'),
  ready: () => call<ReadyModel[]>('models_ready'),
  resources: () => call<LiveResources>('models_resources'),
  watchResources: (enable: boolean) => call<void>('models_resources_watch', { enable }),
  resourceCheck: (modelId: string, quantId: string, context: number) =>
    call<ResourceCheck>('models_resource_check', { modelId, quantId, context }),
  engine: () => call<EngineInfo>('models_engine'),
  engines: () => call<EngineStatus[]>('models_engines'),
  enginePlan: () => call<EnginePlan>('models_engine_plan'),
  engineInstall: () => call<void>('models_engine_install'),
  engineInstallStatus: () => call<InstallProgress>('models_engine_install_status'),
  externalStatus: () => call<ExternalEngine[]>('models_external_status'),
  externalConnect: (kind: ExternalKind, connect: boolean) => call<ExternalEngine[]>('models_external_connect', { kind, connect }),
  remoteList: () => call<RemoteStatus>('models_remote_list'),
  /** Lists the models of a provider without saving. Empty key = the stored one of connection `id`, or the old key of the kind. */
  remoteTest: (kind: RemoteKind, baseUrl: string | null, apiKey: string | null, id: string | null) =>
    call<RemoteTest>('models_remote_test', { kind, baseUrl, apiKey, id }),
  /** Stores the key in the OS keychain and the connection on disk, and offers the model in the chat. */
  remoteSave: (input: RemoteSaveInput) => call<RemoteStatus>('models_remote_save', { input }),
  remoteDelete: (id: string) => call<RemoteStatus>('models_remote_delete', { id }),
  /** Deletes the old key of a kind the user does not want to turn into a connection. */
  remoteLegacyRemove: (kind: RemoteKind) => call<RemoteStatus>('models_remote_legacy_remove', { kind }),
  hfBrowse: (a: { sort: SortKey; search: string; onlyFitting: boolean; listing: Listing; cursor?: string | null }) =>
    call<BrowsePage>('models_hf_browse', { sort: a.sort, search: a.search, onlyFitting: a.onlyFitting, listing: a.listing, cursor: a.cursor ?? null }),
  hfAssess: (repo: string) => call<HfAssessment>('models_hf_assess', { repo }),
  runtimeStatus: () => call<RuntimeStatus>('models_runtime_status'),
  runtimeStart: (modelId: string, quantId: string, context?: number, force?: boolean, options?: LaunchOptions) =>
    call<void>('models_runtime_start', { modelId, quantId, context, force, options: options ?? null }),
  strataPlan: (modelId: string, quantId: string, context: number, options?: LaunchOptions) =>
    call<StrataPlan>('models_strata_plan', { modelId, quantId, context, options: options ?? null }),
  runtimeStop: () => call<void>('models_runtime_stop'),
  runtimeLogs: () => call<string[]>('models_runtime_logs'),
  gatewayInfo: () => call<GatewayInfo>('models_gateway_info'),
  gatewayKeyCreate: (name: string) => call<CreatedApiKey>('models_gateway_key_create', { name }),
  gatewayKeyDelete: (id: string) => call<void>('models_gateway_key_delete', { id }),
  /** The secret of one key, read only when the user asks to see or copy it. */
  gatewayKeyReveal: (id: string) => call<string>('models_gateway_key_reveal', { id }),
  gatewaySetPort: (port: number) => call<GatewayInfo>('models_gateway_set_port', { port }),
  benchmark: () => call<Benchmark>('models_runtime_benchmark'),
  downloadStart: (modelId: string, quantId: string, acceptLicense: boolean) =>
    call<void>('models_download_start', { modelId, quantId, acceptLicense }),
  downloadPause: (modelId: string, quantId: string) => call<void>('models_download_pause', { modelId, quantId }),
  downloadCancel: (modelId: string, quantId: string) => call<void>('models_download_cancel', { modelId, quantId }),
  downloadStatus: () => call<DownloadProgress[]>('models_download_status'),
  remove: (modelId: string, quantId: string) => call<void>('models_delete', { modelId, quantId }),
  hfSearch: (query: string) => call<HfHit[]>('models_hf_search', { query }),
  hfInspect: (repo: string) => call<HfRepo>('models_hf_inspect', { repo }),
  customAddHf: (repo: string, files: string[]) => call<string>('models_custom_add_hf', { repo, files }),
  customImportLocal: (path: string) => call<string>('models_custom_import_local', { path }),
  customRemove: (modelId: string) => call<void>('models_custom_remove', { modelId }),
  /** Native file picker for a .gguf file (tauri dialog plugin); `null` when cancelled. */
  pickGguf: () =>
    call<string | null>('plugin:dialog|open', {
      options: { multiple: false, directory: false, filters: [{ name: 'GGUF', extensions: ['gguf'] }] },
    }),
  onDownload: (cb: (p: DownloadProgress) => void) => on<DownloadProgress>('models://download', cb),
  onRuntime: (cb: (s: RuntimeStatus) => void) => on<RuntimeStatus>('models://runtime', cb),
  onEngineInstall: (cb: (p: InstallProgress) => void) => on<InstallProgress>('models://engine-install', cb),
  onResources: (cb: (r: LiveResources) => void) => on<LiveResources>('models://resources', cb),
}

/** Binary size for display: 5368709120 -> "5.0 GB" (matches what the OS reports as GB). */
export function formatBytes(bytes: number): string {
  const gib = bytes / 1024 ** 3
  if (gib >= 1) return `${gib.toFixed(gib >= 10 ? 0 : 1)} GB`
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`
}

/** Compact count for display: 1234567 -> "1.2M". */
export function formatCount(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K`
  return String(n)
}

/** Context length for display: 32768 -> "32K". */
export function formatContext(tokens: number): string {
  return `${Math.round(tokens / 1024)}K`
}

/**
 * Splits a shell error `code[:param]: message` into its code, optional parameter and human text.
 * The parameter carries the detail a translated message needs: the engine for `engine_missing`,
 * the GGUF architecture for `unsupported_arch`.
 */
export function errorCode(err: unknown): { code: string; param: string; text: string } {
  const raw = String(err instanceof Error ? err.message : err)
  const m = /^([a-z_]+)(?::([A-Za-z0-9_.-]+))?: (.*)$/s.exec(raw)
  return m ? { code: m[1], param: m[2] ?? '', text: m[3] } : { code: '', param: '', text: raw }
}
