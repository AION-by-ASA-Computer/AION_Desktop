/**
 * "Advanced" launch dialog: pick the model and how it runs, beyond the defaults.
 *
 * Role: the power-user side of starting a model. The user chooses the model and version, the
 * context, the drafter used for speculative decoding (a small draft model, the model's own MTP
 * layer, DFlash2, or none), memory and parallelism settings, and, for Strata, its drafting and
 * reasoning options. Only the settings that apply to the chosen model's engine are shown, and the
 * shell re-validates every value (closed lists and ranges, never free text or paths). For Strata the
 * dialog also asks Strata itself what a start would do (download size, warnings, drafter), so a
 * multi-gigabyte first download is never a surprise. Settings are remembered per model version.
 * Used by: ReadyTab.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, Play, RotateCcw, X } from 'lucide-react'
import {
  errorCode, formatBytes, formatContext, modelsApi,
  type Drafting, type DownloadProgress, type Effort, type KvCache, type LaunchOptions, type ReadyModel, type Speculative, type StrataPlan, type Switch,
} from '../../backend/models/api'
import { useT } from '@/i18n/use-t'
import { cleanOptions, loadOptions, saveOptions } from './launchOptions'
import { sameFamily, suggestDrafter } from './drafters'
import { Badge, Btn, EngineBadge } from './ui'

type T = ReturnType<typeof useT>

const keyOf = (m: ReadyModel) => `${m.model_id}/${m.quant_id}`
const SWITCHES: Switch[] = ['auto', 'on', 'off']
const KV: KvCache[] = ['f16', 'q8', 'q4']
const SPEC: Speculative[] = ['none', 'draft_simple', 'draft_mtp', 'draft_dflash2', 'ngram_mod']
const DRAFTING: Drafting[] = ['auto', 'mtp', 'dflash2', 'off']
const EFFORT: Effort[] = ['off', 'low', 'high', 'xhigh']
/** Speculative modes that guess with a separate model. */
const NEEDS_DRAFT_MODEL: Speculative[] = ['draft_simple', 'draft_dflash2']

/** A labelled form row with an optional explanation underneath. */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-medium text-foreground">{label}</span>
      {children}
      {hint ? <span className="text-[11px] text-muted-foreground">{hint}</span> : null}
    </label>
  )
}

const CONTROL = 'focus-ring h-9 w-full rounded-lg border border-border bg-background px-2 text-sm'

/** Group of related settings under a small title. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="rounded-xl border border-border/70 p-3">
      <legend className="px-1 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{title}</legend>
      <div className="grid gap-3 sm:grid-cols-2">{children}</div>
    </fieldset>
  )
}

/** Empty string means "unset": the engine's own default. */
function numberOrUndefined(v: string): number | undefined {
  const n = Number(v)
  return v.trim() === '' || !Number.isFinite(n) ? undefined : Math.round(n)
}

export function AdvancedDialog({ models, initial, onClose, onStart, t, downloads, reload }: {
  models: ReadyModel[]
  initial: ReadyModel
  /** Live download progress by `model/quant`, to show the drafter's progress. */
  downloads: Record<string, DownloadProgress>
  /** Re-reads the ready list (after a drafter finished downloading). */
  reload: () => void
  onClose: () => void
  /** Starts the model with these settings; the dialog stays open until the start is accepted. */
  onStart: (m: ReadyModel, context: number, options: LaunchOptions) => Promise<void>
  t: T
}) {
  const [sel, setSel] = useState(keyOf(initial))
  const m = models.find((x) => keyOf(x) === sel) ?? initial
  const [ctx, setCtx] = useState(initial.default_context)
  const [opts, setOpts] = useState<LaunchOptions>(() => loadOptions(initial.model_id, initial.quant_id))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const set = (patch: Partial<LaunchOptions>) => setOpts((o) => ({ ...o, ...patch }))

  /** Switching model loads that model's own saved settings and default context. */
  const pickModel = (key: string) => {
    const next = models.find((x) => keyOf(x) === key)
    if (!next) return
    setSel(key)
    setCtx(next.default_context)
    setOpts(loadOptions(next.model_id, next.quant_id))
    setErr(null)
  }

  // Strata is asked what this start would do. The answer is tagged with the request it belongs to,
  // so a slow older answer never shows under newer settings.
  const planKey = m.engine === 'strata' ? JSON.stringify([m.model_id, m.quant_id, ctx, cleanOptions(opts)]) : null
  const [planRes, setPlanRes] = useState<{ key: string; plan: StrataPlan | null; error: string | null } | null>(null)
  useEffect(() => {
    if (!planKey) return
    let cancelled = false
    modelsApi
      .strataPlan(m.model_id, m.quant_id, ctx, cleanOptions(opts))
      .then((plan) => !cancelled && setPlanRes({ key: planKey, plan, error: null }))
      .catch((e) => !cancelled && setPlanRes({ key: planKey, plan: null, error: errorCode(e).text }))
    return () => {
      cancelled = true
    }
    // `opts` is covered by planKey; listing it would refetch on every render of an equal object.
  }, [planKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const plan = planRes && planRes.key === planKey ? planRes : null

  // Close on Escape, like any dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const mode = opts.speculative ?? (opts.draft_model ? 'draft_simple' : 'none')
  // Installed GGUF models other than the main one, same-family first (compatible vocabulary), then
  // smallest first: a drafter must be much smaller than the model it speeds up.
  const drafters = models
    .filter((x) => x.engine === 'llama_cpp' && x.model_id !== m.model_id)
    .sort((a, b) => Number(sameFamily(m, b)) - Number(sameFamily(m, a)) || a.size_bytes - b.size_bytes)
  const suggestion = suggestDrafter(m)
  // The suggested drafter, when it is already installed (matched by repository name in its id).
  const suggestedRepoTail = suggestion?.repo.split('/')[1]?.toLowerCase().replace(/-gguf$/, '')
  const suggestedInstalled = suggestion
    ? drafters.find((x) => x.model_id.toLowerCase().includes(suggestedRepoTail ?? '\0'))
    : undefined
  // Download of the suggested drafter: idle -> working (assess, register, download) -> auto-select.
  const [drafterJob, setDrafterJob] = useState<{ key: string | null; error: string | null; working: boolean }>({ key: null, error: null, working: false })
  const drafterProgress = drafterJob.key ? downloads[drafterJob.key] : undefined
  const fetchDrafter = () => {
    if (!suggestion) return
    setDrafterJob({ key: null, error: null, working: true })
    modelsApi
      .hfAssess(suggestion.repo)
      .then(async (a) => {
        const file = a.files.find((f) => f.quant_id === suggestion.quant) ?? a.files[0]
        if (!file) throw new Error('no GGUF file in the drafter repository')
        const modelId = await modelsApi.customAddHf(suggestion.repo, [file.path])
        await modelsApi.downloadStart(modelId, file.quant_id, false)
        setDrafterJob({ key: `${modelId}/${file.quant_id}`, error: null, working: true })
      })
      .catch((e) => setDrafterJob({ key: null, error: errorCode(e).text, working: false }))
  }
  // When the drafter finished: refresh the ready list and select it as the draft model.
  useEffect(() => {
    if (!drafterJob.key || drafterProgress?.state !== 'done') return
    const [model_id, quant_id] = [drafterJob.key.slice(0, drafterJob.key.lastIndexOf('/')), drafterJob.key.slice(drafterJob.key.lastIndexOf('/') + 1)]
    reload()
    // Reacting to an event of an external store (the download finished), which is what effects are
    // for; there is no render-time value to derive the selected draft model from.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpts((o) => ({ ...o, speculative: o.speculative ?? 'draft_simple', draft_model: { model_id, quant_id } }))
    setDrafterJob({ key: null, error: null, working: false })
  }, [drafterProgress?.state]) // eslint-disable-line react-hooks/exhaustive-deps
  // A failed download is derived from the progress instead of copied into state by an effect: the
  // error shows up and the "working" spinner stops as soon as the download store reports `failed`.
  const drafterFailed = drafterProgress?.state === 'failed'
  const drafterError = drafterJob.error ?? (drafterFailed ? (drafterProgress?.error ?? 'download failed') : null)
  const drafterWorking = drafterJob.working && !drafterFailed
  const draftKey = opts.draft_model ? `${opts.draft_model.model_id}/${opts.draft_model.quant_id}` : ''

  const start = () => {
    setErr(null)
    setBusy(true)
    const clean = cleanOptions(opts)
    onStart(m, ctx, clean)
      // Remember the settings only once the shell accepted them.
      .then(() => saveOptions(m.model_id, m.quant_id, clean))
      .catch((e) => setErr(errorCode(e).text))
      .finally(() => setBusy(false))
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={t('desktop.models.adv.title')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-border bg-background shadow-xl">
        <header className="flex items-start gap-3 border-b border-border px-5 py-4">
          <div className="min-w-0 flex-1">
            <h3 className="text-base font-semibold">{t('desktop.models.adv.title')}</h3>
            <p className="text-xs text-muted-foreground">{t('desktop.models.adv.subtitle')}</p>
          </div>
          <Btn variant="ghost" size="sm" aria-label={t('desktop.models.adv.close')} onClick={onClose}><X className="h-4 w-4" aria-hidden /></Btn>
        </header>

        <div className="flex flex-col gap-4 overflow-y-auto px-5 py-4">
          <Section title={t('desktop.models.adv.model')}>
            <Field label={t('desktop.models.adv.model')}>
              <select className={CONTROL} value={sel} onChange={(e) => pickModel(e.target.value)}>
                {models.map((x) => <option key={keyOf(x)} value={keyOf(x)}>{x.name} · {x.quant_id}</option>)}
              </select>
            </Field>
            <Field label={t('desktop.models.contextLabel')}>
              <select className={CONTROL} value={ctx} onChange={(e) => setCtx(Number(e.target.value))}>
                {m.context_options.map((c) => <option key={c} value={c}>{formatContext(c)}</option>)}
              </select>
            </Field>
            <p className="flex items-center gap-2 text-xs text-muted-foreground sm:col-span-2">
              <EngineBadge engine={m.engine} />{t(`desktop.models.adv.runsOn_${m.engine}`)}
            </p>
          </Section>

          {m.engine !== 'omlx' ? (
            <Section title={t('desktop.models.adv.performance')}>
              <Field label={t('desktop.models.adv.parallel')} hint={t('desktop.models.adv.parallelHint')}>
                <input type="number" min={1} max={64} placeholder={m.engine === 'strata' ? '1' : t('desktop.models.adv.auto')} className={CONTROL} value={opts.parallel ?? ''} onChange={(e) => set({ parallel: numberOrUndefined(e.target.value) })} />
              </Field>
              <Field label={t('desktop.models.adv.kv')} hint={t('desktop.models.adv.kvHint')}>
                <select className={CONTROL} value={opts.kv_cache ?? ''} onChange={(e) => set({ kv_cache: (e.target.value || undefined) as KvCache | undefined })}>
                  <option value="">{t('desktop.models.adv.default')}</option>
                  {KV.map((k) => <option key={k} value={k}>{t(`desktop.models.adv.kvOption.${k}`)}</option>)}
                </select>
              </Field>
            </Section>
          ) : (
            <p className="rounded-xl border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">{t('desktop.models.adv.omlxNone')}</p>
          )}

          {m.engine === 'llama_cpp' ? (
            <>
              <Section title={t('desktop.models.adv.hardware')}>
                <Field label={t('desktop.models.adv.flash')}>
                  <select className={CONTROL} value={opts.flash_attention ?? ''} onChange={(e) => set({ flash_attention: (e.target.value || undefined) as Switch | undefined })}>
                    <option value="">{t('desktop.models.adv.default')}</option>
                    {SWITCHES.map((s) => <option key={s} value={s}>{t(`desktop.models.adv.switch.${s}`)}</option>)}
                  </select>
                </Field>
                <Field label={t('desktop.models.adv.threads')}>
                  <input type="number" min={1} max={256} placeholder={t('desktop.models.adv.auto')} className={CONTROL} value={opts.threads ?? ''} onChange={(e) => set({ threads: numberOrUndefined(e.target.value) })} />
                </Field>
                <Field label={t('desktop.models.adv.gpuLayers')} hint={t('desktop.models.adv.gpuLayersHint')}>
                  <input type="number" min={0} max={1000} placeholder={t('desktop.models.adv.auto')} className={CONTROL} value={opts.gpu_layers ?? ''} onChange={(e) => set({ gpu_layers: numberOrUndefined(e.target.value) })} />
                </Field>
              </Section>
              <Section title={t('desktop.models.adv.speculative')}>
                <Field label={t('desktop.models.adv.specMode')} hint={t(`desktop.models.adv.specHint.${mode}`)}>
                  <select
                    className={CONTROL}
                    value={mode}
                    onChange={(e) => {
                      const next = e.target.value as Speculative
                      // A mode that needs no model drops a draft model chosen earlier.
                      set({ speculative: next === 'none' ? undefined : next, draft_model: NEEDS_DRAFT_MODEL.includes(next) ? opts.draft_model : undefined, draft_max: next === 'none' ? undefined : opts.draft_max })
                    }}
                  >
                    {SPEC.map((s) => <option key={s} value={s}>{t(`desktop.models.adv.specMode_${s}`)}</option>)}
                  </select>
                </Field>
                {NEEDS_DRAFT_MODEL.includes(mode) ? (
                  <>
                  <Field label={t('desktop.models.adv.draftModel')} hint={drafters.length ? t('desktop.models.adv.draftHint') : t('desktop.models.adv.noDrafters')}>
                    <select
                      className={CONTROL}
                      value={draftKey}
                      onChange={(e) => {
                        const d = drafters.find((x) => keyOf(x) === e.target.value)
                        set({ draft_model: d ? { model_id: d.model_id, quant_id: d.quant_id } : undefined })
                      }}
                    >
                      <option value="">{t('desktop.models.adv.chooseDraft')}</option>
                      {drafters.map((x) => (
                        <option key={keyOf(x)} value={keyOf(x)}>
                          {x.name} · {x.quant_id} · {formatBytes(x.size_bytes)}{sameFamily(m, x) ? ` · ${t('desktop.models.adv.sameFamily')}` : ''}
                        </option>
                      ))}
                    </select>
                  </Field>
                  <div className="flex flex-col gap-1 text-xs sm:col-span-2">
                    {suggestion && !suggestedInstalled ? (
                      <>
                        <div className="flex flex-wrap items-center gap-2">
                          <Btn size="sm" onClick={fetchDrafter} disabled={drafterWorking}>
                            {drafterWorking ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                            {t('desktop.models.adv.downloadDrafter', { name: suggestion.name })}
                          </Btn>
                          {drafterProgress && drafterProgress.total_bytes > 0 ? (
                            <span className="tabular-nums text-muted-foreground">{Math.round((100 * drafterProgress.downloaded_bytes) / drafterProgress.total_bytes)}%</span>
                          ) : null}
                        </div>
                        <span className="text-[11px] text-muted-foreground">{t('desktop.models.adv.downloadDrafterHint', { family: suggestion.family })}</span>
                      </>
                    ) : !suggestion ? (
                      <span className="text-[11px] text-muted-foreground">{t('desktop.models.adv.noDrafterKnown')}</span>
                    ) : null}
                    {drafterError ? <span role="alert" className="text-destructive">{drafterError}</span> : null}
                  </div>
                  </>
                ) : null}
                {mode !== 'none' ? (
                  <Field label={t('desktop.models.adv.draftMax')} hint={t('desktop.models.adv.draftMaxHint')}>
                    <input type="number" min={1} max={64} placeholder={t('desktop.models.adv.auto')} className={CONTROL} value={opts.draft_max ?? ''} onChange={(e) => set({ draft_max: numberOrUndefined(e.target.value) })} />
                  </Field>
                ) : null}
              </Section>
            </>
          ) : null}

          {m.engine === 'strata' ? (
            <>
              <Section title={t('desktop.models.adv.strata')}>
                <Field label={t('desktop.models.adv.drafting')} hint={t('desktop.models.adv.draftingHint')}>
                  <select className={CONTROL} value={opts.drafting ?? ''} onChange={(e) => set({ drafting: (e.target.value || undefined) as Drafting | undefined })}>
                    <option value="">{t('desktop.models.adv.default')}</option>
                    {DRAFTING.map((d) => <option key={d} value={d}>{t(`desktop.models.adv.draftingOption.${d}`)}</option>)}
                  </select>
                </Field>
                <Field label={t('desktop.models.adv.mtp')} hint={t('desktop.models.adv.mtpHint')}>
                  <select className={CONTROL} value={opts.mtp ?? ''} onChange={(e) => set({ mtp: (e.target.value || undefined) as Switch | undefined })}>
                    <option value="">{t('desktop.models.adv.default')}</option>
                    {SWITCHES.map((s) => <option key={s} value={s}>{t(`desktop.models.adv.switch.${s}`)}</option>)}
                  </select>
                </Field>
                <Field label={t('desktop.models.adv.effort')} hint={t('desktop.models.adv.effortHint')}>
                  <select className={CONTROL} value={opts.effort ?? ''} onChange={(e) => set({ effort: (e.target.value || undefined) as Effort | undefined })}>
                    <option value="">{t('desktop.models.adv.default')}</option>
                    {EFFORT.map((x) => <option key={x} value={x}>{t(`desktop.models.adv.effortOption.${x}`)}</option>)}
                  </select>
                </Field>
              </Section>
              <div role="status" className="rounded-xl bg-muted/50 px-3 py-3 text-xs">
                <p className="mb-1 font-medium">{t('desktop.models.adv.planTitle')}</p>
                {!plan ? (
                  <p className="text-muted-foreground"><Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin" aria-hidden />{t('desktop.models.adv.planning')}</p>
                ) : plan.error ? (
                  <p className="text-muted-foreground">{plan.error}</p>
                ) : plan.plan ? (
                  <>
                    <p className={plan.plan.download_gb > 0 ? 'font-medium text-warning' : 'text-success'}>
                      {plan.plan.download_gb > 0 ? t('desktop.models.adv.willDownload', { gb: plan.plan.download_gb.toFixed(1) }) : t('desktop.models.adv.noDownload')}
                    </p>
                    {plan.plan.drafting ? <p className="mt-1 text-muted-foreground">{plan.plan.drafting}</p> : null}
                    {plan.plan.warnings.map((w) => <p key={w} className="mt-1 text-muted-foreground">{w}</p>)}
                  </>
                ) : null}
              </div>
            </>
          ) : null}

          {err ? <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p> : null}
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
          <Btn variant="ghost" onClick={() => { setOpts({}); setErr(null) }} disabled={Object.keys(cleanOptions(opts)).length === 0}>
            <RotateCcw className="h-4 w-4" aria-hidden />{t('desktop.models.adv.reset')}
          </Btn>
          <div className="flex items-center gap-2">
            {m.running ? <Badge tone="warn">{t('desktop.models.adv.restart')}</Badge> : null}
            <Btn variant="ghost" onClick={onClose}>{t('desktop.models.adv.cancel')}</Btn>
            <Btn variant="primary" disabled={busy || !m.engine_installed || !m.launchable} onClick={start}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
              {t('desktop.models.adv.start')}
            </Btn>
          </div>
        </footer>
      </div>
    </div>
  )
}
