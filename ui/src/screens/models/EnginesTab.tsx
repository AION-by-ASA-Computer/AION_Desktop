/**
 * "Engines" tab: the programs that run models, and how to get them.
 *
 * Role: shows the three engines AION drives itself and picks between from what each model needs:
 * llama.cpp (GGUF; AION installs it, with a one-click install of the build that matches this
 * computer's OS, CPU and GPU), Strata (Strata packs) and oMLX (MLX models, Apple Silicon). The
 * last two are separate apps the user installs, so their cards show whether they were found and
 * how to install them. Below, the engines the user may already run, Ollama and LM Studio, whose
 * models can be used from AION without copying them. Data comes from
 * `useModels` (engine) and from `modelsApi.externalStatus` (detected apps); actions call the
 * shell, which verifies the download (SHA-256) and wires pi. Used by: ModelsPage.
 */
import { useEffect, useState } from 'react'
import { CheckCircle2, Copy, Download, ExternalLink, Loader2, PlugZap, RefreshCw } from 'lucide-react'
import { errorCode, formatBytes, modelsApi, type EnginePlan, type EngineStatus, type ExternalEngine, type InstallProgress } from '../../backend/models/api'
import { useDesktopT } from '../../i18n/desktop'
import type { ModelsData } from './useModels'
import { Badge, Btn, Dot } from './ui'

type T = ReturnType<typeof useDesktopT>

const BUSY = new Set(['resolving', 'downloading', 'verifying', 'extracting'])

/** The engine AION installs and runs itself. */
function OwnEngine({ data, t }: { data: ModelsData; t: T }) {
  const { engine, refreshEngine } = data
  const [plan, setPlan] = useState<EnginePlan | null>(null)
  const [progress, setProgress] = useState<InstallProgress | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // What would be installed (shown on the button) and any installation already under way.
  useEffect(() => {
    // The error is stored as a code and translated at render time, so this effect does not
    // depend on `t` (whose identity changes) and runs once.
    modelsApi.enginePlan().then(setPlan).catch((e) => setErr(errorCode(e).code === 'unsupported_platform' ? 'unsupported_platform' : errorCode(e).text))
    void modelsApi.engineInstallStatus().then(setProgress)
    let off: (() => void) | undefined
    let cancelled = false
    void modelsApi.onEngineInstall((p) => {
      setProgress(p)
      // Finished: the engine location changed, so the page-level status must be re-read.
      if (p.state === 'done') refreshEngine()
    }).then((u) => (cancelled ? u() : (off = u)))
    return () => {
      cancelled = true
      off?.()
    }
  }, [refreshEngine])

  const busy = progress ? BUSY.has(progress.state) : false
  const pct = progress && progress.total_bytes ? Math.min(100, (progress.downloaded_bytes / progress.total_bytes) * 100) : 0
  const install = () => {
    setErr(null)
    modelsApi.engineInstall().catch((e) => setErr(errorCode(e).text))
  }

  return (
    <section className="rounded-2xl border border-border bg-card/60 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">llama.cpp</h3>
            <Badge tone="info">{t('desktop.models.engines.managed')}</Badge>
            {engine?.found ? <Badge tone="good"><CheckCircle2 className="h-3 w-3" aria-hidden />{t('desktop.models.engines.ready')}</Badge> : <Badge tone="bad">{t('desktop.models.rail.engineMissing')}</Badge>}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{t('desktop.models.engines.llamaHelp')}</p>
          {engine?.found ? (
            <p className="mt-2 break-all text-xs text-muted-foreground">
              {engine.installed_tag ? t('desktop.models.engines.installed', { tag: engine.installed_tag, variant: engine.installed_variant ?? '' }) : t('desktop.models.engines.external')}
              {' · '}
              {engine.path}
            </p>
          ) : null}
        </div>
        <Btn variant={engine?.found ? 'secondary' : 'primary'} disabled={busy || !plan} onClick={install}>
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : engine?.found ? <RefreshCw className="h-4 w-4" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
          {engine?.found ? t('desktop.models.engines.reinstall') : t('desktop.models.engines.install')}
          {plan ? <span className="text-[11px] opacity-80">· {plan.variant} · {formatBytes(plan.size_bytes)}</span> : null}
        </Btn>
      </div>
      {busy && progress ? (
        <div className="mt-3">
          <div className="h-1.5 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
            <div className="h-full bg-primary transition-[width]" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-[11px] text-muted-foreground tabular-nums">
            {t(`desktop.models.engines.state.${progress.state}`)}
            {progress.total_bytes ? ` · ${formatBytes(progress.downloaded_bytes)} / ${formatBytes(progress.total_bytes)}` : ''}
          </p>
        </div>
      ) : null}
      {progress?.state === 'failed' && progress.error ? <p role="alert" className="mt-3 rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{progress.error}</p> : null}
      {err ? <p role="alert" className="mt-3 text-xs text-destructive">{err === 'unsupported_platform' ? t('desktop.models.engines.unsupported') : err}</p> : null}
      {!engine?.found ? <p className="mt-3 break-all text-[11px] text-muted-foreground">{t('desktop.models.engines.manual', { dir: engine?.runtime_dir ?? '' })}</p> : null}
    </section>
  )
}

/** An engine AION drives but does not install (Strata, oMLX): status and how to get it. */
function AppEngineCard({ e, t }: { e: EngineStatus; t: T }) {
  const [copied, setCopied] = useState(false)
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <section className="rounded-2xl border border-border bg-card/60 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{e.name}</h3>
        <Badge>{t(`desktop.models.engines.format.${e.format}`)}</Badge>
        <Badge>{e.license}</Badge>
        {!e.supported_here ? <Badge tone="warn">{t('desktop.models.engines.notForThisComputer')}</Badge>
          : e.installed ? <Badge tone="good"><CheckCircle2 className="h-3 w-3" aria-hidden />{t('desktop.models.engines.found')}</Badge>
          : <Badge tone="bad">{t('desktop.models.engines.notInstalled')}</Badge>}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">{t(`desktop.models.engines.help_${e.engine}`)}</p>
      {e.installed ? (
        <p className="mt-2 break-all text-xs text-muted-foreground">{e.version ? `${e.version} · ` : ''}{e.path}</p>
      ) : e.supported_here && e.install ? (
        <div className="mt-3 flex flex-col gap-2">
          <p className="text-xs">{t('desktop.models.engines.installIt', { name: e.name })}</p>
          {e.install.command ? (
            <div className="flex items-start gap-2 rounded-lg bg-muted px-3 py-2">
              <code className="min-w-0 flex-1 break-all font-mono text-[11px] leading-relaxed">{e.install.command}</code>
              <Btn size="sm" variant="ghost" className="h-7 shrink-0 px-2" aria-label={t('desktop.models.engines.copy')} onClick={() => copy(e.install!.command!)}>
                {copied ? <CheckCircle2 className="h-3.5 w-3.5 text-success" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
              </Btn>
            </div>
          ) : null}
          <a href={e.install.url} target="_blank" rel="noreferrer" className="focus-ring inline-flex w-fit items-center gap-1 rounded text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground">
            <ExternalLink className="h-3 w-3" aria-hidden />{t('desktop.models.engines.releases', { name: e.name })}
          </a>
          <p className="text-[11px] text-muted-foreground">{t('desktop.models.engines.afterInstall')}</p>
        </div>
      ) : null}
    </section>
  )
}

/** One external engine (Ollama or LM Studio) and its models. */
function ExternalCard({ e, onToggle, busy, t }: { e: ExternalEngine; onToggle: () => void; busy: boolean; t: T }) {
  return (
    <section className="rounded-2xl border border-border bg-card/60 p-4">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{e.name}</h3>
            <Dot tone={e.running ? 'good' : 'neutral'} />
            <span className="text-xs text-muted-foreground">
              {e.running ? t('desktop.models.engines.running') : e.installed ? t('desktop.models.engines.notRunning') : t('desktop.models.engines.notInstalled')}
            </span>
            {e.connected ? <Badge tone="good"><PlugZap className="h-3 w-3" aria-hidden />{t('desktop.models.engines.connected')}</Badge> : null}
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            {e.running ? t('desktop.models.engines.modelCount', { n: e.models.length }) : e.installed ? t('desktop.models.engines.startIt', { name: e.name }) : t('desktop.models.engines.getIt', { name: e.name })}
          </p>
        </div>
        <Btn variant={e.connected ? 'secondary' : 'primary'} disabled={busy || (!e.running && !e.connected)} onClick={onToggle}>
          {e.connected ? t('desktop.models.engines.disconnect') : t('desktop.models.engines.connect')}
        </Btn>
      </div>
      {e.running && e.models.length ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {e.models.map((m) => (
            <li key={m.id}><Badge>{m.id}{m.size_bytes ? ` · ${formatBytes(m.size_bytes)}` : ''}</Badge></li>
          ))}
        </ul>
      ) : null}
      {e.connected ? <p className="mt-3 text-[11px] text-muted-foreground">{t('desktop.models.engines.connectedHint')}</p> : null}
    </section>
  )
}

export function EnginesTab({ data, t }: { data: ModelsData; t: T }) {
  const [external, setExternal] = useState<ExternalEngine[] | null>(null)
  const [apps, setApps] = useState<EngineStatus[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    modelsApi.externalStatus().then(setExternal).catch((e) => setErr(errorCode(e).text))
    // Strata and oMLX are detected on disk (not through the network), so this is read once.
    modelsApi.engines().then((l) => setApps(l.filter((x) => !x.managed))).catch((e) => setErr(errorCode(e).text))
  }, [])

  const toggle = (e: ExternalEngine) => {
    setBusy(true)
    setErr(null)
    modelsApi
      .externalConnect(e.kind, !e.connected)
      .then(setExternal)
      .catch((x) => setErr(errorCode(x).code === 'not_running' ? t('desktop.models.engines.startIt', { name: e.name }) : errorCode(x).text))
      .finally(() => setBusy(false))
  }

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="mb-1 text-sm font-semibold">{t('desktop.models.engines.title')}</h2>
        <p className="mb-3 text-xs text-muted-foreground">{t('desktop.models.engines.autoSwitch')}</p>
        <div className="flex flex-col gap-3">
          <OwnEngine data={data} t={t} />
          {apps === null ? <p className="text-sm text-muted-foreground">{t('desktop.models.loading')}</p> : apps.map((e) => <AppEngineCard key={e.engine} e={e} t={t} />)}
        </div>
      </div>
      <div>
        <h2 className="mb-1 text-sm font-semibold">{t('desktop.models.engines.othersTitle')}</h2>
        <p className="mb-3 text-xs text-muted-foreground">{t('desktop.models.engines.othersHelp')}</p>
        {err ? <p role="alert" className="mb-2 text-xs text-destructive">{err}</p> : null}
        <div className="flex flex-col gap-3">
          {external === null ? <p className="text-sm text-muted-foreground">{t('desktop.models.loading')}</p> : external.map((e) => <ExternalCard key={e.kind} e={e} busy={busy} onToggle={() => toggle(e)} t={t} />)}
        </div>
      </div>
    </div>
  )
}
