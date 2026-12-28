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
import { useEffect, useState } from 'react'
import { Loader2, Play, RotateCcw, SlidersHorizontal } from 'lucide-react'

import {
  errorCode, formatBytes, formatContext, modelsApi,
  type Drafting, type DownloadProgress, type Effort, type KvCache, type LaunchOptions, type ReadyModel, type Speculative, type StrataPlan, type Switch,
} from '../../backend/models/api'
import { cleanOptions, loadOptions, saveOptions } from './launchOptions'
import { sameFamily, suggestDrafter } from './drafters'
import { Btn, Dialog, FIELD, Field, FieldGroup, Notice, Pick, Status, type T } from './ui'

const keyOf = (m: ReadyModel) => `${m.model_id}/${m.quant_id}`
const SWITCHES: Switch[] = ['auto', 'on', 'off']
const KV: KvCache[] = ['f16', 'q8', 'q4']
const SPEC: Speculative[] = ['none', 'draft_simple', 'draft_mtp', 'draft_dflash2', 'ngram_mod']
const DRAFTING: Drafting[] = ['auto', 'mtp', 'dflash2', 'off']
const EFFORT: Effort[] = ['off', 'low', 'high', 'xhigh']
/** Speculative modes that guess with a separate model. */
const NEEDS_DRAFT_MODEL: Speculative[] = ['draft_simple', 'draft_dflash2']

const CONTROL = `${FIELD} w-full`

/** Empty string means "unset": the engine's own default. */
function numberOrUndefined(v: string): number | undefined {
  const n = Number(v)
  return v.trim() === '' || !Number.isFinite(n) ? undefined : Math.round(n)
}

export function AdvancedDialog({ models, initial, context, onClose, onStart, t, downloads, reload }: {
  models: ReadyModel[]
  initial: ReadyModel
  /** Context chosen for `initial` in the list. */
  context: number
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
  const [ctx, setCtx] = useState(context)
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

  /** "Let the engine decide", first option of most lists. */
  const byDefault = { value: '', label: t('desktop.models.adv.default') }

  return (
    <Dialog
      wide
      icon={<SlidersHorizontal className="h-5 w-5" aria-hidden />}
      title={t('desktop.models.adv.title')}
      subtitle={t('desktop.models.adv.subtitle')}
      closeLabel={t('desktop.models.adv.close')}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" className="mr-auto" onClick={() => { setOpts({}); setErr(null) }} disabled={Object.keys(cleanOptions(opts)).length === 0}>
            <RotateCcw className="h-4 w-4" aria-hidden />{t('desktop.models.adv.reset')}
          </Btn>
          {m.running ? <Status tone="warn">{t('desktop.models.adv.restart')}</Status> : null}
          <Btn variant="ghost" onClick={onClose}>{t('desktop.models.adv.cancel')}</Btn>
          <Btn variant="primary" disabled={busy || !m.engine_installed || !m.launchable} onClick={start}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Play className="h-4 w-4" aria-hidden />}
            {t('desktop.models.adv.start')}
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-8">
        <FieldGroup title={t('desktop.models.adv.model')}>
          <Field label={t('desktop.models.adv.model')}>
            <Pick value={sel} onChange={pickModel} options={models.map((x) => ({ value: keyOf(x), label: `${x.name} · ${x.quant_id}` }))} />
          </Field>
          <Field label={t('desktop.models.contextLabel')}>
            <Pick value={String(ctx)} onChange={(v) => setCtx(Number(v))} options={m.context_options.map((c) => ({ value: String(c), label: formatContext(c) }))} />
          </Field>
          <div className="flex flex-col gap-1 text-xs leading-snug text-muted-foreground sm:col-span-2">
            <p>{t(`desktop.models.adv.runsOn_${m.engine}`)}</p>
            {m.engine === 'strata' ? <p>{t('desktop.models.strataFirstLaunch')}</p> : null}
            {m.arch_estimated ? <p>{t('desktop.models.archEstimated')}</p> : null}
            {m.path ? <p className="font-mono [overflow-wrap:anywhere]">{m.path}</p> : null}
          </div>
        </FieldGroup>

        {m.engine !== 'omlx' ? (
          <FieldGroup title={t('desktop.models.adv.performance')}>
            <Field label={t('desktop.models.adv.parallel')} hint={t('desktop.models.adv.parallelHint')}>
              <input type="number" min={1} max={64} placeholder={m.engine === 'strata' ? '1' : t('desktop.models.adv.auto')} className={CONTROL} value={opts.parallel ?? ''} onChange={(e) => set({ parallel: numberOrUndefined(e.target.value) })} />
            </Field>
            <Field label={t('desktop.models.adv.kv')} hint={t('desktop.models.adv.kvHint')}>
              <Pick value={opts.kv_cache ?? ''} onChange={(v) => set({ kv_cache: (v || undefined) as KvCache | undefined })} options={[byDefault, ...KV.map((k) => ({ value: k, label: t(`desktop.models.adv.kvOption.${k}`) }))]} />
            </Field>
          </FieldGroup>
        ) : (
          <p className="text-sm leading-relaxed text-muted-foreground">{t('desktop.models.adv.omlxNone')}</p>
        )}

        {m.engine === 'llama_cpp' ? (
          <>
            <FieldGroup title={t('desktop.models.adv.hardware')}>
              <Field label={t('desktop.models.adv.flash')}>
                <Pick value={opts.flash_attention ?? ''} onChange={(v) => set({ flash_attention: (v || undefined) as Switch | undefined })} options={[byDefault, ...SWITCHES.map((s) => ({ value: s, label: t(`desktop.models.adv.switch.${s}`) }))]} />
              </Field>
              <Field label={t('desktop.models.adv.threads')}>
                <input type="number" min={1} max={256} placeholder={t('desktop.models.adv.auto')} className={CONTROL} value={opts.threads ?? ''} onChange={(e) => set({ threads: numberOrUndefined(e.target.value) })} />
              </Field>
              <Field label={t('desktop.models.adv.gpuLayers')} hint={t('desktop.models.adv.gpuLayersHint')}>
                <input type="number" min={0} max={1000} placeholder={t('desktop.models.adv.auto')} className={CONTROL} value={opts.gpu_layers ?? ''} onChange={(e) => set({ gpu_layers: numberOrUndefined(e.target.value) })} />
              </Field>
            </FieldGroup>
            <FieldGroup title={t('desktop.models.adv.speculative')}>
              <Field label={t('desktop.models.adv.specMode')} hint={t(`desktop.models.adv.specHint.${mode}`)}>
                <Pick
                  value={mode}
                  onChange={(v) => {
                    const next = v as Speculative
                    // A mode that needs no model drops a draft model chosen earlier.
                    set({ speculative: next === 'none' ? undefined : next, draft_model: NEEDS_DRAFT_MODEL.includes(next) ? opts.draft_model : undefined, draft_max: next === 'none' ? undefined : opts.draft_max })
                  }}
                  options={SPEC.map((s) => ({ value: s, label: t(`desktop.models.adv.specMode_${s}`) }))}
                />
              </Field>
              {NEEDS_DRAFT_MODEL.includes(mode) ? (
                <>
                <Field label={t('desktop.models.adv.draftModel')} hint={drafters.length ? t('desktop.models.adv.draftHint') : t('desktop.models.adv.noDrafters')}>
                  <Pick
                    value={draftKey}
                    onChange={(v) => {
                      const d = drafters.find((x) => keyOf(x) === v)
                      set({ draft_model: d ? { model_id: d.model_id, quant_id: d.quant_id } : undefined })
                    }}
                    options={[
                      { value: '', label: t('desktop.models.adv.chooseDraft') },
                      ...drafters.map((x) => ({
                        value: keyOf(x),
                        label: `${x.name} · ${x.quant_id} · ${formatBytes(x.size_bytes)}${sameFamily(m, x) ? ` · ${t('desktop.models.adv.sameFamily')}` : ''}`,
                      })),
                    ]}
                  />
                </Field>
                <div className="flex flex-col gap-1 text-xs sm:col-span-2">
                  {suggestion && !suggestedInstalled ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <Btn size="sm" onClick={fetchDrafter} disabled={drafterWorking}>
                          {drafterWorking ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
                          {t('desktop.models.adv.downloadDrafter', { name: suggestion.name })}
                        </Btn>
                        {drafterProgress && drafterProgress.total_bytes > 0 ? (
                          <span className="tabular-nums text-muted-foreground">{Math.round((100 * drafterProgress.downloaded_bytes) / drafterProgress.total_bytes)}%</span>
                        ) : null}
                      </div>
                      <span className="text-xs text-muted-foreground">{t('desktop.models.adv.downloadDrafterHint', { family: suggestion.family })}</span>
                    </>
                  ) : !suggestion ? (
                    <span className="text-xs text-muted-foreground">{t('desktop.models.adv.noDrafterKnown')}</span>
                  ) : null}
                  {drafterError ? <Notice tone="bad">{drafterError}</Notice> : null}
                </div>
                </>
              ) : null}
              {mode !== 'none' ? (
                <Field label={t('desktop.models.adv.draftMax')} hint={t('desktop.models.adv.draftMaxHint')}>
                  <input type="number" min={1} max={64} placeholder={t('desktop.models.adv.auto')} className={CONTROL} value={opts.draft_max ?? ''} onChange={(e) => set({ draft_max: numberOrUndefined(e.target.value) })} />
                </Field>
              ) : null}
            </FieldGroup>
          </>
        ) : null}

        {m.engine === 'strata' ? (
          <>
            <FieldGroup title={t('desktop.models.adv.strata')}>
              <Field label={t('desktop.models.adv.drafting')} hint={t('desktop.models.adv.draftingHint')}>
                <Pick value={opts.drafting ?? ''} onChange={(v) => set({ drafting: (v || undefined) as Drafting | undefined })} options={[byDefault, ...DRAFTING.map((d) => ({ value: d, label: t(`desktop.models.adv.draftingOption.${d}`) }))]} />
              </Field>
              <Field label={t('desktop.models.adv.mtp')} hint={t('desktop.models.adv.mtpHint')}>
                <Pick value={opts.mtp ?? ''} onChange={(v) => set({ mtp: (v || undefined) as Switch | undefined })} options={[byDefault, ...SWITCHES.map((s) => ({ value: s, label: t(`desktop.models.adv.switch.${s}`) }))]} />
              </Field>
              <Field label={t('desktop.models.adv.effort')} hint={t('desktop.models.adv.effortHint')}>
                <Pick value={opts.effort ?? ''} onChange={(v) => set({ effort: (v || undefined) as Effort | undefined })} options={[byDefault, ...EFFORT.map((x) => ({ value: x, label: t(`desktop.models.adv.effortOption.${x}`) }))]} />
              </Field>
            </FieldGroup>
            <div role="status" className="rounded-2xl bg-foreground/[0.05] px-4 py-3.5 text-sm">
              <p className="mb-1 font-medium">{t('desktop.models.adv.planTitle')}</p>
              {!plan ? (
                <p className="text-muted-foreground"><Loader2 className="mr-1 inline h-4 w-4 animate-spin" aria-hidden />{t('desktop.models.adv.planning')}</p>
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

        {err ? <Notice tone="bad">{err}</Notice> : null}
      </div>
    </Dialog>
  )
}
