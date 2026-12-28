/**
 * "Engines" tab: the programs that run models, how to get them, and what this computer offers them.
 *
 * Role: shows the three engines AION drives itself and picks between from what each model needs: llama.cpp (GGUF;
 * installed by AION with one click, in the build that matches this computer's OS, CPU and GPU), Strata (Strata
 * packs) and oMLX (MLX models, Apple Silicon). The last two are separate apps the user installs, so their rows
 * say whether they were found and how to install them. Then the engines the user may already run, Ollama and
 * LM Studio, whose models can be used from AION without copying them, and the detected hardware. Data comes from
 * `useModels` and `modelsApi.externalStatus`; actions call the shell, which verifies the download (SHA-256) and
 * wires pi. Used by: ModelsSection.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { Check, Copy, Download, ExternalLink, Loader2, RefreshCw } from 'lucide-react'

import { SettingsGroup, SettingsRow } from '@/screens/settings/parts'
import { errorCode, formatBytes, modelsApi, type EnginePlan, type EngineStatus, type ExternalEngine, type InstallProgress } from '../../backend/models/api'
import type { ModelsData } from './useModels'
import { Badge, Bar, Btn, Notice, Status, type T } from './ui'

const BUSY = new Set(['resolving', 'downloading', 'verifying', 'extracting'])

/** One engine: its name and state, what it is for, its action on the right and any detail below. */
function EngineRow({ name, state, help, action, children }: { name: string; state: ReactNode; help: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="px-6 py-5">
      <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
        <div className="min-w-56 flex-1">
          <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">{name}{state}</h3>
          <p className="mt-1 max-w-[64ch] text-[0.93em] leading-snug text-muted-foreground">{help}</p>
        </div>
        {action}
      </div>
      {children}
    </div>
  )
}

/** Small print of a row: paths, versions. */
const Detail = ({ children }: { children: ReactNode }) => <p className="mt-2 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]">{children}</p>

/** The engine AION installs and runs itself. */
function OwnEngine({ data, t }: { data: ModelsData; t: T }) {
  const { engine, refreshEngine } = data
  const [plan, setPlan] = useState<EnginePlan | null>(null)
  const [progress, setProgress] = useState<InstallProgress | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // What would be installed (shown under the button) and any installation already under way.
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
  const found = !!engine?.found
  const install = () => {
    setErr(null)
    modelsApi.engineInstall().catch((e) => setErr(errorCode(e).text))
  }

  return (
    <EngineRow
      name="llama.cpp"
      state={engine ? <Status tone={found ? 'good' : 'bad'}>{t(found ? 'desktop.models.engines.ready' : 'desktop.models.rail.engineMissing')}</Status> : null}
      help={t('desktop.models.engines.llamaHelp')}
      action={
        <div className="flex flex-col items-end gap-1.5">
          <Btn variant={found ? 'secondary' : 'primary'} disabled={busy || !plan} onClick={install}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : found ? <RefreshCw className="h-4 w-4" aria-hidden /> : <Download className="h-4 w-4" aria-hidden />}
            {t(found ? 'desktop.models.engines.reinstall' : 'desktop.models.engines.install')}
          </Btn>
          {plan ? <span className="text-xs tabular-nums text-muted-foreground">{plan.variant}, {formatBytes(plan.size_bytes)}</span> : null}
        </div>
      }
    >
      {found ? (
        <Detail>
          {engine?.installed_tag ? t('desktop.models.engines.installed', { tag: engine.installed_tag, variant: engine.installed_variant ?? '' }) : t('desktop.models.engines.external')}
          {' · '}{engine?.path}
        </Detail>
      ) : engine ? (
        <Detail>{t('desktop.models.engines.manual', { dir: engine.runtime_dir })}</Detail>
      ) : null}
      {busy && progress ? (
        <div className="mt-4">
          <Bar value={progress.total_bytes ? progress.downloaded_bytes / progress.total_bytes : 0} />
          <p className="mt-1.5 text-xs tabular-nums text-muted-foreground">
            {t(`desktop.models.engines.state.${progress.state}`)}
            {progress.total_bytes ? ` · ${formatBytes(progress.downloaded_bytes)} / ${formatBytes(progress.total_bytes)}` : ''}
          </p>
        </div>
      ) : null}
      {progress?.state === 'failed' && progress.error ? <Notice tone="bad" className="mt-3">{progress.error}</Notice> : null}
      {err ? <Notice tone="bad" className="mt-3">{err === 'unsupported_platform' ? t('desktop.models.engines.unsupported') : err}</Notice> : null}
    </EngineRow>
  )
}

/** An engine AION drives but does not install (Strata, oMLX): state and how to get it. */
function AppEngine({ e, t }: { e: EngineStatus; t: T }) {
  const [copied, setCopied] = useState(false)
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <EngineRow
      name={e.name}
      state={
        <Status tone={e.installed && e.supported_here ? 'good' : 'neutral'}>
          {t(!e.supported_here ? 'desktop.models.engines.notForThisComputer' : e.installed ? 'desktop.models.engines.found' : 'desktop.models.engines.notInstalled')}
        </Status>
      }
      help={t(`desktop.models.engines.help_${e.engine}`)}
      action={<span className="text-xs text-muted-foreground">{e.license}</span>}
    >
      {e.installed ? (
        <Detail>{e.version ? `${e.version} · ` : ''}{e.path}</Detail>
      ) : e.supported_here && e.install ? (
        <div className="mt-4 text-[0.93em]">
          {e.install.command ? (
            <>
              <p className="mb-2">{t('desktop.models.engines.installIt', { name: e.name })}</p>
              <div className="flex items-start gap-2 rounded-xl bg-foreground/[0.06] py-2 pl-4 pr-2">
                <code className="min-w-0 flex-1 self-center break-all font-mono text-xs leading-relaxed">{e.install.command}</code>
                <Btn size="icon" variant="ghost" aria-label={t('desktop.models.engines.copy')} title={t('desktop.models.engines.copy')} onClick={() => copy(e.install!.command!)}>
                  {copied ? <Check className="h-4 w-4 text-success" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
                </Btn>
              </div>
            </>
          ) : null}
          <p className="mt-2 text-muted-foreground">{t('desktop.models.engines.afterInstall')}</p>
          <a href={e.install.url} target="_blank" rel="noreferrer" className="focus-ring mt-2 inline-flex items-center gap-1.5 rounded underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground">
            {t('desktop.models.engines.releases', { name: e.name })}<ExternalLink className="h-3.5 w-3.5" aria-hidden />
          </a>
        </div>
      ) : null}
    </EngineRow>
  )
}

/** One external engine (Ollama or LM Studio) and its models. */
function ExternalRow({ e, onToggle, busy, t }: { e: ExternalEngine; onToggle: () => void; busy: boolean; t: T }) {
  return (
    <EngineRow
      name={e.name}
      state={
        <Status tone={e.connected || e.running ? 'good' : 'neutral'}>
          {t(`desktop.models.engines.${e.connected ? 'connected' : e.running ? 'running' : e.installed ? 'notRunning' : 'notInstalled'}`)}
        </Status>
      }
      help={
        e.connected
          ? t('desktop.models.engines.connectedHint')
          : e.running
            ? t('desktop.models.engines.modelCount', { n: e.models.length })
            : t(e.installed ? 'desktop.models.engines.startIt' : 'desktop.models.engines.getIt', { name: e.name })
      }
      // Nothing to connect to while the app is closed: the text says to open it.
      action={
        e.running || e.connected ? (
          <Btn variant={e.connected ? 'ghost' : 'secondary'} disabled={busy} onClick={onToggle}>{t(e.connected ? 'desktop.models.engines.disconnect' : 'desktop.models.engines.connect')}</Btn>
        ) : null
      }
    >
      {e.running && e.models.length ? (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {e.models.map((m) => <li key={m.id}><Badge>{m.id}{m.size_bytes ? ` · ${formatBytes(m.size_bytes)}` : ''}</Badge></li>)}
        </ul>
      ) : null}
    </EngineRow>
  )
}

/** What AION detected about this computer: it decides which models fit and which engine build is installed. */
function Computer({ data, t }: { data: ModelsData; t: T }) {
  const { hardware } = data
  if (!hardware) return null
  const gpu = hardware.gpus[0]
  const facts: Array<[string, string]> = [
    [t('desktop.models.rail.cpu'), `${hardware.cpu_name}${hardware.physical_cores ? ` · ${t('desktop.models.rail.cores', { n: hardware.physical_cores })}` : ''}`],
    [t('desktop.models.rail.graphics'), gpu ? `${gpu.name}${gpu.vram_total_bytes ? ` · ${formatBytes(gpu.vram_total_bytes)}` : ''}` : t('desktop.models.rail.noGpu')],
    [t(gpu?.unified ? 'desktop.models.rail.unified' : 'desktop.models.rail.ram'), formatBytes(hardware.ram_total_bytes)],
    [t('desktop.models.rail.backend'), hardware.backend.toUpperCase()],
    [t('desktop.models.rail.finetune'), t(hardware.finetune.eligible ? 'desktop.models.rail.yes' : 'desktop.models.rail.no')],
  ]
  return (
    <SettingsGroup title={t('desktop.models.rail.computer')} action={<Btn variant="ghost" onClick={data.redetect}><RefreshCw className="h-4 w-4" aria-hidden />{t('desktop.models.rail.redetect')}</Btn>}>
      {facts.map(([title, value]) => <SettingsRow key={title} title={title}><p className="text-sm tabular-nums text-muted-foreground">{value}</p></SettingsRow>)}
      {hardware.warnings.map((w) => <p key={w} className="px-6 py-5 text-[0.93em] leading-snug text-warning">{t(`desktop.models.warn.${w}`)}</p>)}
    </SettingsGroup>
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
    <>
      <SettingsGroup title={t('desktop.models.engines.title')} intro={t('desktop.models.engines.autoSwitch')}>
        <OwnEngine data={data} t={t} />
        {apps?.map((e) => <AppEngine key={e.engine} e={e} t={t} />)}
      </SettingsGroup>
      {err ? <Notice tone="bad" className="mt-6">{err}</Notice> : null}
      <SettingsGroup title={t('desktop.models.engines.othersTitle')} intro={t('desktop.models.engines.othersHelp')}>
        {external === null ? <p className="px-6 py-5 text-sm text-muted-foreground">{t('desktop.models.loading')}</p> : external.map((e) => <ExternalRow key={e.kind} e={e} busy={busy} onToggle={() => toggle(e)} t={t} />)}
      </SettingsGroup>
      <Computer data={data} t={t} />
    </>
  )
}
