/**
 * Mock answers for the models commands, used only when the UI runs outside the Tauri shell.
 *
 * Role: lets the Models screens be designed, screenshotted and tested in a plain browser
 * (`vite` dev server), as the architecture doc suggests ("pagine smoke con dati simulati"). It
 * simulates a 24 GB Apple Silicon Mac with two installed models, a running engine that takes a
 * moment to load, and downloads that progress. Never bundled behaviour in the real app: `api.ts`
 * calls it only when `__TAURI_INTERNALS__` is absent.
 */
import type {
  ApiKeyInfo, BrowsePage, CatalogEntry, Engine, EngineStatus, ExternalEngine, HfAssessment, RemoteConnection, RemoteModel, RemoteSaveInput, RemoteStatus, HfCard, InstallProgress, DownloadProgress, HfRepo, LiveResources, QuantAssessment, ReadyModel, ResourceCheck, RuntimeStatus,
} from './api'

const G = 1024 ** 3
type Cb = (payload: never) => void
const listeners = new Map<string, Set<Cb>>()

function emit(event: string, payload: unknown) {
  listeners.get(event)?.forEach((cb) => (cb as (p: unknown) => void)(payload))
}

export function mockListen<T>(event: string, cb: (p: T) => void): Promise<() => void> {
  const set = listeners.get(event) ?? new Set()
  set.add(cb as Cb)
  listeners.set(event, set)
  return Promise.resolve(() => void set.delete(cb as Cb))
}

let runtime: RuntimeStatus = { state: 'stopped', model_id: null, quant_id: null, port: null, context_tokens: null, pid: null, started_at: null, need_bytes: null, error: null, engine: null }
const downloads = new Map<string, DownloadProgress>()
// The mock starts with the engine installed; the install flow can be tried by flipping this.
// The stable local API: two keys to start with, secrets kept apart as the real keychain does.
const gatewaySecrets = new Map<string, string>([['k1', 'sk-aion-0123456789abcdef0123456789abcdef0123456789abcdef'], ['k2', 'sk-aion-fedcba9876543210fedcba9876543210fedcba9876543210']])
let gatewayKeys: ApiKeyInfo[] = [
  { id: 'k1', name: 'Hermes', hint: 'sk-aion-…cdef', created_at: 1_797_000_000, last_used_at: 1_797_300_000 },
  { id: 'k2', name: 'Open WebUI', hint: 'sk-aion-…3210', created_at: 1_797_100_000, last_used_at: null },
]
let gatewayPort = 11500
let engineInstalled = true
// oMLX is installed in the mock, Strata is not: both starting paths can be seen.
const omlxInstalled = true
let installProgress: InstallProgress = { state: 'idle', tag: 'b13304', variant: null, downloaded_bytes: 0, total_bytes: 0, error: null }

/** Simulates the engine installation: download progress, extraction, done. */
function fakeInstall() {
  let done = 0
  const total = 17586324
  const step = () => {
    done = Math.min(total, done + total * 0.1)
    const state = done >= total ? 'extracting' : 'downloading'
    installProgress = { state, tag: 'b13304', variant: 'macos-arm64', downloaded_bytes: Math.round(done), total_bytes: total, error: null }
    emit('models://engine-install', installProgress)
    if (done < total) setTimeout(step, 250)
    else setTimeout(() => {
      engineInstalled = true
      installProgress = { ...installProgress, state: 'done' }
      emit('models://engine-install', installProgress)
    }, 700)
  }
  step()
}

/** On-premise endpoint state for UI development: any address containing "fail" is unreachable. */
let remote: RemoteStatus = { connections: [], legacy_keys: ['openai'] }
const remoteModels: RemoteModel[] = [{ id: 'AION-Qwen4-35B-A3B-TF', display_name: null, context_window: 262144, max_output_tokens: 32768, reasoning: true, vision: false }]

let external: ExternalEngine[] = [
  { kind: 'ollama', name: 'Ollama', base_url: 'http://127.0.0.1:11434', installed: true, running: true, connected: false, models: [{ id: 'qwen3:8b', size_bytes: 5.2 * G }, { id: 'llama3.2:3b', size_bytes: 2 * G }] },
  { kind: 'lm_studio', name: 'LM Studio', base_url: 'http://127.0.0.1:1234', installed: true, running: false, connected: false, models: [] },
]

const card = (repo: string, params: number, active: number, fit: 'good' | 'slow' | 'not_suitable', quant: string | null, tps: number | null, dl: number, extra = {}): HfCard => ({
  repo, name: repo.split('/')[1], developer: repo.split('/')[0], downloads: dl, likes: Math.round(dl / 900), updated: '2026-12-10T09:05:17.000Z', license: 'apache-2.0', gated: false,
  params_b: params, active_params_b: active, moe: active < params, architecture: 'qwen3', context_length: 40960, capabilities: ['tools'],
  estimate: { fit, quant, size_bytes: quant ? Math.round(params * 0.6 * G) : null, context_tokens: quant ? 32768 : null, tokens_per_s: tps, placement: quant ? ('unified' as const) : null, approximate: false },
  engine: 'llama_cpp', format: 'gguf', arch_supported: true, runnable_here: true, ...extra,
})

function browse(page: number, listing: string): BrowsePage {
  // Each family is a different listing, served by a different engine.
  if (listing === 'mlx') {
    const mlx = (repo: string, params: number, tps: number, dl: number) => card(repo, params, params, 'good', '4bit', tps, dl, { engine: 'omlx', format: 'mlx', architecture: '' })
    return { items: [mlx('mlx-community/Qwen3-8B-4bit', 8.2, 41, 310000), mlx('mlx-community/Llama-3.2-3B-Instruct-4bit', 3.2, 78, 205000), mlx('mlx-community/Qwen3-30B-A3B-4bit', 30.5, 36, 120000)], next_cursor: null, scanned: 12 }
  }
  if (listing === 'strata') {
    return { items: [card('strata-engine/Qwen4-35B-A3B-Strata', 35, 3, 'slow', 'Compact', 9, 4200, { engine: 'strata', format: 'strata', architecture: 'strata-ple' })], next_cursor: null, scanned: 1 }
  }
  const first = [
    card('unsloth/Qwen3-8B-GGUF', 8.2, 8.2, 'good', 'Q6_K', 24, 1922010),
    card('bartowski/Llama-3.2-3B-Instruct-GGUF', 3.2, 3.2, 'good', 'Q8_0', 52, 1130000, { license: 'llama3.2' }),
    card('unsloth/Qwen3-30B-A3B-Instruct-2507-GGUF', 30.5, 3, 'good', 'Q3_K_M', 38, 760000),
    card('ornith-ai/Ornith-1.5-9B-GGUF', 9.2, 9.2, 'good', 'Q5_K_M', 19, 410000, { capabilities: ['tools', 'reasoning'] }),
    card('someone/Big-70B-GGUF', 70.6, 70.6, 'not_suitable', null, null, 98000),
    card('gated-org/Gemma-Locked-12B-GGUF', 12, 12, 'slow', 'Q4_K_M', 8, 52000, { gated: true, license: 'gemma' }),
    // A GGUF the installed llama.cpp cannot load: shown, flagged, not downloadable.
    card('someone/New-Arch-9B-GGUF', 9, 9, 'good', 'Q4_K_M', 20, 33000, { architecture: 'brand-new-arch', arch_supported: false, runnable_here: false }),
  ]
  return { items: page ? first.slice(0, 2).map((c) => ({ ...c, repo: c.repo + '-v2', name: c.name + '-v2' })) : first, next_cursor: page ? null : 'https://huggingface.co/api/models?cursor=mock', scanned: 40 }
}

function assessment(repo = ''): HfAssessment {
  const e = catalog()[4]
  const base = { gated: false, engine: 'llama_cpp' as Engine, arch_supported: true, architecture: 'qwen3', runnable_here: true, launchable: true }
  if (repo.startsWith('strata-engine/')) {
    // Strata packs: one quantization per build, nothing to download here.
    const quants = [q('Compact', 14.2, 9, 32768, true), q('Balanced', 23.2, 7, 32768, true), q('Ultra', 26.2, null, null, false)]
    return { ...base, engine: 'strata', architecture: null, entry: entry('hf-strata-engine-qwen4-35b-a3b-strata', 'Qwen4-35B-A3B-Strata', 'strata-engine', 35, 'slow', 'Compact', quants, { custom: true, arch_estimated: true, engine: 'strata', active_params_b: 3 }), files: quants.map((x) => ({ quant_id: x.quant_id, path: `Qwen4-35B-A3B-${x.quant_id}.strata` })) }
  }
  if (repo.startsWith('mlx-community/')) {
    const quants = [q('4bit', 4.3, 41, 40960)]
    return { ...base, engine: 'omlx', architecture: null, entry: entry('hf-mlx-community-qwen3-8b-4bit', 'Qwen3-8B-4bit', 'mlx-community', 8.2, 'good', '4bit', quants, { custom: true, engine: 'omlx' }), files: [{ quant_id: '4bit', path: '' }] }
  }
  if (repo.startsWith('someone/')) return { ...base, arch_supported: false, runnable_here: false, architecture: 'brand-new-arch', entry: { ...e, id: 'hf-someone-new-arch', name: 'New-Arch-9B', developer: 'someone' }, files: e.quants.map((x) => ({ quant_id: x.id, path: `New-Arch-9B-${x.id}.gguf` })) }
  return { ...base, entry: { ...e, id: 'hf-unsloth-qwen3-8b-gguf', name: 'Qwen3-8B', developer: 'unsloth' }, files: e.quants.map((x) => ({ quant_id: x.id, path: `Qwen3-8B-${x.id}.gguf` })) }
}

const q = (quant_id: string, gb: number, speed: number | null, ctx: number | null, fits = true, installed = false): QuantAssessment => ({
  quant_id, size_bytes: Math.round(gb * G), fits, blocked_by: fits ? null : 'memory', placement: ctx ? 'unified' : null,
  context_tokens: ctx, memory_needed_bytes: ctx ? Math.round(gb * G + 3 * G) : null, est_tokens_per_s: speed, speed_approximate: false, installed,
})

function entry(id: string, name: string, dev: string, params: number, fit: CatalogEntry['recommendation']['fit'], chosen: string | null, quants: QuantAssessment[], extra: Partial<CatalogEntry> = {}): CatalogEntry {
  return {
    id, name, developer: dev, license: { id: 'apache-2.0', requires_acceptance: false }, total_params_b: params, active_params_b: params,
    capabilities: ['tools'], tool_tested: false, custom: false, arch_estimated: false, engine: 'llama_cpp',
    quants: quants.map((x) => ({ id: x.quant_id, bits: Number(x.quant_id[1]), size_bytes: x.size_bytes })),
    recommendation: { model_id: id, fit, chosen_quant: chosen, quants }, ...extra,
  }
}

const catalog = (): CatalogEntry[] => [
  entry('qwen3-14b', 'Qwen3 14B', 'Alibaba (Qwen)', 14.8, 'good', 'Q4_K_M', [q('Q3_K_M', 7.3, 21, 40960), q('Q4_K_M', 9, 17, 32768, true, true), q('Q5_K_M', 10.5, 14, 32768), q('Q6_K', 12.1, 12, 16384), q('Q8_0', 15.7, 9, 16384)], { capabilities: ['tools', 'reasoning'] }),
  entry('qwen3-8b', 'Qwen3 8B', 'Alibaba (Qwen)', 8.2, 'good', 'Q5_K_M', [q('Q3_K_M', 4.1, 38, 40960), q('Q4_K_M', 5, 31, 40960, true, true), q('Q5_K_M', 5.9, 26, 40960), q('Q6_K', 6.7, 22, 40960), q('Q8_0', 8.7, 17, 32768)], { capabilities: ['tools', 'reasoning'] }),
  entry('gemma-3-12b-it', 'Gemma 3 12B Instruct', 'Google', 12.2, 'slow', 'Q4_K_M', [q('Q3_K_M', 6, 8, 65536), q('Q4_K_M', 7.3, 7, 65536), q('Q8_0', 12.5, null, 16384)], { license: { id: 'gemma', requires_acceptance: true }, capabilities: [] }),
  entry('qwen3-30b-a3b-instruct-2507', 'Qwen3 30B-A3B Instruct 2507', 'Alibaba (Qwen)', 30.5, 'not_suitable', null, [q('Q3_K_M', 14.7, null, null, false), q('Q4_K_M', 18.6, null, null, false)], { active_params_b: 3.3 }),
  entry('hf-bartowski-llama-3-1-8b', 'Llama 3.1 8B Instruct', 'bartowski', 8, 'good', 'Q4_K_M', [q('Q4_K_M', 4.9, 31, 32768)], { custom: true, arch_estimated: true, license: { id: 'llama3.1', requires_acceptance: true } }),
]

const check = (level: ResourceCheck['level'], ctx: number, need: number, free: number): ResourceCheck => ({
  level, context_tokens: ctx, placement: 'unified', need_bytes: Math.round(need * G), free_bytes: Math.round(free * G), pool: 'unified', suggested_context: level === 'ok' ? null : 16384,
})

const ready = (): ReadyModel[] => [
  { model_id: 'qwen3-14b', quant_id: 'Q4_K_M', name: 'Qwen3 14B', developer: 'Alibaba (Qwen)', license: 'apache-2.0', capabilities: ['tools', 'reasoning'], tool_tested: false, custom: false, arch_estimated: false, engine: 'llama_cpp', engine_installed: true, launchable: true, size_bytes: Math.round(9 * G), path: '/models/qwen3-14b/Q4_K_M.gguf', context_options: [40960, 32768, 16384], default_context: 32768, est_tokens_per_s: 17, speed_approximate: false, check: check('tight', 32768, 14.3, 15.6), running: runtime.model_id === 'qwen3-14b' && runtime.state !== 'stopped' },
  { model_id: 'hf-mlx-community-qwen3-8b-4bit', quant_id: '4bit', name: 'Qwen3-8B-4bit', developer: 'mlx-community', license: 'apache-2.0', capabilities: [], tool_tested: false, custom: true, arch_estimated: false, engine: 'omlx', engine_installed: omlxInstalled, launchable: true, size_bytes: Math.round(4.3 * G), path: '/models/mlx/hf-mlx-community-qwen3-8b-4bit', context_options: [40960, 32768, 16384], default_context: 32768, est_tokens_per_s: 41, speed_approximate: false, check: check('ok', 32768, 8.5, 15.6), running: runtime.model_id === 'hf-mlx-community-qwen3-8b-4bit' && runtime.state !== 'stopped' },
  { model_id: 'hf-strata-engine-qwen4-35b-a3b-strata', quant_id: 'Compact', name: 'Qwen4-35B-A3B-Strata', developer: 'strata-engine', license: 'apache-2.0', capabilities: [], tool_tested: false, custom: true, arch_estimated: true, engine: 'strata', engine_installed: false, launchable: true, size_bytes: Math.round(14.2 * G), path: '', context_options: [65536, 32768, 16384], default_context: 32768, est_tokens_per_s: 9, speed_approximate: true, check: check('tight', 32768, 18, 15.6), running: runtime.model_id === 'hf-strata-engine-qwen4-35b-a3b-strata' && runtime.state !== 'stopped' },
  { model_id: 'qwen3-8b', quant_id: 'Q4_K_M', name: 'Qwen3 8B', developer: 'Alibaba (Qwen)', license: 'apache-2.0', capabilities: ['tools', 'reasoning'], tool_tested: false, custom: false, arch_estimated: false, engine: 'llama_cpp', engine_installed: true, launchable: true, size_bytes: Math.round(5 * G), path: '/models/qwen3-8b/Q4_K_M.gguf', context_options: [40960, 32768, 16384], default_context: 32768, est_tokens_per_s: 31, speed_approximate: false, check: check('ok', 32768, 10.3, 15.6), running: runtime.model_id === 'qwen3-8b' && runtime.state !== 'stopped' },
]

const resources = (): LiveResources => ({
  ram_total_bytes: 24 * G, ram_available_bytes: Math.round((runtime.state === 'ready' ? 5.5 : 15.6) * G),
  vram_total_bytes: null, vram_free_bytes: null, engine_rss_bytes: runtime.state === 'ready' ? Math.round(9.4 * G) : null,
})

function setRuntime(next: Partial<RuntimeStatus>) {
  runtime = { ...runtime, ...next }
  emit('models://runtime', runtime)
}

const hf: HfRepo = {
  repo: 'bartowski/Llama-3.1-8B-GGUF', revision: 'a'.repeat(40), license: 'llama3.1', gated: false, engine: 'llama_cpp', arch_supported: true, gguf_arch: 'llama', params_b: 8,
  files: [
    { path: 'Llama-3.1-8B-Q4_K_M.gguf', size_bytes: Math.round(4.9 * G), sha256: 'a', quant: 'Q4_K_M', sharded: false },
    { path: 'Llama-3.1-8B-Q8_0.gguf', size_bytes: Math.round(8.5 * G), sha256: 'b', quant: 'Q8_0', sharded: false },
    { path: 'Llama-3.1-8B-f16-00001-of-00002.gguf', size_bytes: Math.round(16 * G), sha256: 'c', quant: 'F16', sharded: true },
  ],
}

/** Simulates a download: 4% every 300 ms, then done. */
function fakeDownload(model_id: string, quant_id: string, total: number) {
  const key = `${model_id}/${quant_id}`
  let done = 0
  const tick = () => {
    const cur = downloads.get(key)
    if (cur?.state === 'paused' || cur?.state === 'cancelled') return
    done = Math.min(total, done + total * 0.04)
    const p: DownloadProgress = { model_id, quant_id, state: done >= total ? 'done' : 'downloading', downloaded_bytes: Math.round(done), total_bytes: total, error: null }
    downloads.set(key, p)
    emit('models://download', p)
    if (done < total) setTimeout(tick, 300)
  }
  tick()
}

export async function mockInvoke(cmd: string, args: Record<string, unknown> = {}): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 120))
  switch (cmd) {
    case 'models_hardware':
      return {
        os: 'Darwin', arch: 'aarch64', cpu_name: 'Apple M4 Pro', physical_cores: 12, ram_total_bytes: 24 * G, ram_available_bytes: 15.6 * G,
        gpus: [{ name: 'Apple M4 Pro', backend: 'metal', unified: true, vram_total_bytes: null, vram_free_bytes: null, bandwidth_gbps: 273, bandwidth_approx: false }],
        backend: 'metal', disk_free_bytes: 512 * G, models_dir: '/Users/you/Library/Application Support/AION/models', finetune: { eligible: true, code: 'apple_ok' }, warnings: [],
      }
    case 'models_catalog': return catalog()
    case 'models_ready': return ready()
    case 'models_resources': return resources()
    case 'models_resources_watch': return undefined
    case 'models_resource_check': return check(Number(args.context) > 32768 ? 'insufficient' : 'ok', Number(args.context), 12, 15.6)
    case 'models_engine': return { found: engineInstalled, path: engineInstalled ? '/Users/you/Library/Application Support/AION/runtime/engines/b13304-macos-arm64/llama-b13304/llama-server' : null, runtime_dir: '/Users/you/Library/Application Support/AION/runtime', installed_tag: engineInstalled ? 'b13304' : null, installed_variant: engineInstalled ? 'macos-arm64' : null, pinned_tag: 'b13304' }
    case 'models_engines': {
      const list: EngineStatus[] = [
        { engine: 'strata', name: 'Strata', supported_here: true, installed: false, path: null, version: null, managed: false, format: 'strata', license: 'MIT', install: { url: 'https://github.com/Niko1221/Strata/releases/latest', command: 'curl -fsSL https://raw.githubusercontent.com/Niko1221/Strata/main/install.sh -o install.sh && sh install.sh' } },
        { engine: 'omlx', name: 'oMLX', supported_here: true, installed: omlxInstalled, path: '/opt/homebrew/bin/omlx', version: '0.4.1', managed: false, format: 'mlx', license: 'Apache-2.0', install: { url: 'https://github.com/jundot/omlx/releases/latest', command: 'brew tap jundot/omlx https://github.com/jundot/omlx && brew install jundot/omlx/omlx' } },
      ]
      return list satisfies EngineStatus[]
    }
    case 'models_strata_plan': return { download_gb: 28.1, text: 'About 28.1 GB to download.', warnings: ['Qwen Qwen4-35B-A3B Compact: may run slower.'], drafting: "Drafting: MTP (DFlash2 isn't available on this graphics card)" }
    case 'models_engine_plan': return { tag: 'b13304', variant: 'macos-arm64', size_bytes: 17586324 }
    case 'models_engine_install': fakeInstall(); return undefined
    case 'models_engine_install_status': return installProgress
    case 'models_external_status': return external
    case 'models_remote_list': return remote
    case 'models_remote_test': return { base_url: String(args.baseUrl ?? ''), latency_ms: 42, models: remoteModels }
    case 'models_remote_save': {
      const i = args.input as RemoteSaveInput
      const c: RemoteConnection = { ...i, id: i.id ?? Math.random().toString(36).slice(2, 10), key_configured: true }
      const rest = remote.connections.filter((x) => x.id !== c.id)
      remote = { ...remote, connections: [...rest, c] }
      return remote
    }
    case 'models_remote_delete': remote = { ...remote, connections: remote.connections.filter((x) => x.id !== args.id) }; return remote
    case 'models_remote_legacy_remove': remote = { ...remote, legacy_keys: remote.legacy_keys.filter((k) => k !== args.kind) }; return remote
    case 'models_external_connect': external = external.map((e) => (e.kind === args.kind ? { ...e, connected: Boolean(args.connect) } : e)); return external
    case 'models_hf_browse': return browse(args.cursor ? 1 : 0, String(args.listing ?? 'gguf'))
    case 'models_hf_assess': return assessment(String(args.repo ?? ''))
    case 'models_runtime_status': return runtime
    case 'models_runtime_start':
      // The engine each model needs: starting another kind replaces the running one.
      if (String(args.modelId).includes('strata')) return Promise.reject(new Error('engine_missing:strata: the strata command was not found'))
      setRuntime({ state: 'starting', engine: String(args.modelId).includes('mlx') ? 'omlx' : 'llama_cpp', model_id: String(args.modelId), quant_id: String(args.quantId), port: 51234, context_tokens: Number(args.context ?? 32768), pid: 4242, started_at: Math.floor(Date.now() / 1000), need_bytes: 14 * G, error: null })
      setTimeout(() => setRuntime({ state: 'ready' }), 1800)
      return undefined
    case 'models_runtime_stop': setRuntime({ state: 'stopped', engine: null, model_id: null, quant_id: null, port: null, pid: null, started_at: null, need_bytes: null }); return undefined
    case 'models_gateway_info': case 'models_gateway_set_port': {
      if (cmd === 'models_gateway_set_port') gatewayPort = Number(args.port)
      return { base_url: `http://127.0.0.1:${gatewayPort}/v1`, port: gatewayPort, preferred_port: gatewayPort, listen_error: null, alias: 'aion-local', model: runtime.state === 'ready' ? runtime.model_id : null, engine: runtime.state === 'ready' ? 'llama.cpp' : null, keys: gatewayKeys, keys_error: null }
    }
    case 'models_gateway_key_create': {
      const id = `k${gatewayKeys.length + 10}`
      const key = `sk-aion-${Math.random().toString(16).slice(2).padEnd(48, '0').slice(0, 48)}`
      const info: ApiKeyInfo = { id, name: String(args.name), hint: `sk-aion-…${key.slice(-4)}`, created_at: Math.floor(Date.now() / 1000), last_used_at: null }
      gatewaySecrets.set(id, key)
      gatewayKeys = [...gatewayKeys, info]
      return { ...info, key }
    }
    case 'models_gateway_key_delete': gatewayKeys = gatewayKeys.filter((k) => k.id !== args.id); return undefined
    case 'models_gateway_key_reveal': return gatewaySecrets.get(String(args.id)) ?? ''
    case 'models_runtime_logs': return ['load_tensors: offloading 41 layers to GPU', 'llama_context: n_ctx = 32768', 'main: server is listening on http://127.0.0.1:51234']
    case 'models_runtime_benchmark': return { generation_tokens_per_s: 19.4, prompt_tokens_per_s: 212.7, generated_tokens: 96 }
    case 'models_download_start': fakeDownload(String(args.modelId), String(args.quantId), 5 * G); return undefined
    case 'models_download_pause': { const k = `${args.modelId}/${args.quantId}`; const c = downloads.get(k); if (c) { const p = { ...c, state: 'paused' as const }; downloads.set(k, p); emit('models://download', p) } return undefined }
    case 'models_download_cancel': { const k = `${args.modelId}/${args.quantId}`; const c = downloads.get(k); if (c) { const p = { ...c, state: 'cancelled' as const }; downloads.set(k, p); emit('models://download', p) } return undefined }
    case 'models_download_status': return [...downloads.values()]
    case 'models_delete': case 'models_custom_remove': return undefined
    case 'models_hf_search': return [{ id: 'bartowski/Llama-3.1-8B-GGUF', downloads: 480213, likes: 312 }, { id: 'unsloth/Llama-3.1-8B-GGUF', downloads: 120044, likes: 98 }]
    case 'models_hf_inspect': return hf
    case 'models_custom_add_hf': case 'models_custom_import_local': return 'hf-bartowski-llama-3-1-8b'
    case 'plugin:dialog|open': return '/Users/you/Downloads/my-model-Q4_K_M.gguf'
    default: throw new Error(`mock: unknown command ${cmd}`)
  }
}
