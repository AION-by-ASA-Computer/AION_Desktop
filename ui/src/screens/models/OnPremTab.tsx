/**
 * "On-Premise" tab: connect a model server the company runs itself (vLLM or any
 * OpenAI-compatible endpoint on the local network) and use its models in the chat.
 *
 * Role: the user types the endpoint address and an API key (always asked: pi needs one, and a
 * server without authentication accepts any value), tests the connection to see the models it
 * serves, then connects. The shell (`src-tauri/src/models/onprem.rs`) does the network calls,
 * keeps the key in the OS keychain and registers the provider in pi; the key never comes back to
 * the WebView, only whether one is stored. Used by: ModelsPage.
 */
import { useEffect, useState } from 'react'
import { Brain, CheckCircle2, Eye, Loader2, PlugZap, Server } from 'lucide-react'
import { errorCode, modelsApi, type OnPremModel, type OnPremStatus } from '../../backend/models/api'
import { useT } from '@/i18n/use-t'
import { formatTokens } from './onprem'
import { Badge, Btn, Dot } from './ui'

type T = ReturnType<typeof useT>

/** Error codes the shell returns (`code: text`) that have their own translated message. */
const KNOWN_ERRORS = new Set(['invalid_url', 'unreachable', 'unauthorized', 'not_openai', 'no_models', 'missing_key'])

/** Translated message for a shell error, keeping the technical detail for the unknown ones. */
function errorText(err: unknown, t: T): string {
  const { code, text } = errorCode(err)
  return KNOWN_ERRORS.has(code) ? t(`desktop.models.onprem.err.${code}`, { detail: text }) : text
}

/** One model of the server, with what it can do. */
function ModelRow({ m, t }: { m: OnPremModel; t: T }) {
  return (
    <li className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card/60 px-4 py-2.5">
      <span className="min-w-0 flex-1 break-all font-mono text-sm">{m.id}</span>
      {m.context_window ? <Badge>{t('desktop.models.onprem.context', { n: formatTokens(m.context_window) })}</Badge> : null}
      {m.reasoning ? <Badge tone="info"><Brain className="h-3 w-3" aria-hidden />{t('desktop.models.onprem.reasoning')}</Badge> : null}
      {m.vision ? <Badge tone="info"><Eye className="h-3 w-3" aria-hidden />{t('desktop.models.onprem.vision')}</Badge> : null}
    </li>
  )
}

export function OnPremTab({ t }: { t: T }) {
  const [status, setStatus] = useState<OnPremStatus | null>(null)
  const [url, setUrl] = useState('')
  const [key, setKey] = useState('')
  // Models of the last successful test (or of the saved connection) and the address that answered.
  const [found, setFound] = useState<{ base_url: string; models: OnPremModel[] } | null>(null)
  const [busy, setBusy] = useState<'test' | 'connect' | 'disconnect' | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // Load the saved endpoint once: fill the address and show the models it had.
  useEffect(() => {
    modelsApi.onpremStatus().then((s) => {
      setStatus(s)
      setUrl(s.base_url)
      if (s.connected) setFound({ base_url: s.base_url, models: s.models })
    }).catch((e) => setErr(errorCode(e).text))
  }, [])

  const keyStored = status?.key_configured ?? false
  // A key is required, but when one is stored the field may stay empty to keep it.
  const keyMissing = !key.trim() && !keyStored

  /** Runs one shell call with the busy indicator and the translated error. */
  const run = <R,>(kind: 'test' | 'connect' | 'disconnect', p: Promise<R>, ok: (r: R) => void) => {
    setBusy(kind)
    setErr(null)
    p.then(ok).catch((e) => setErr(errorText(e, t))).finally(() => setBusy(null))
  }

  const test = () => run('test', modelsApi.onpremTest(url, key), (r) => {
    setFound(r)
    // The shell may have added `/v1`: show the address that really works.
    setUrl(r.base_url)
  })
  const connect = () => run('connect', modelsApi.onpremConnect(url, key), (s) => {
    setStatus(s)
    setUrl(s.base_url)
    setFound({ base_url: s.base_url, models: s.models })
    // The key is now in the keychain: do not keep it in the WebView's memory.
    setKey('')
  })
  const disconnect = () => run('disconnect', modelsApi.onpremDisconnect(), (s) => {
    setStatus(s)
    setFound(null)
  })

  const connected = status?.connected ?? false
  // Editing the address after a test hides the stale model list until the next test.
  const shownModels = found && found.base_url === url.trim().replace(/\/+$/, '') ? found.models : null

  return (
    <div className="flex flex-col gap-4">
      <div>
        <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Server className="h-4 w-4" aria-hidden />{t('desktop.models.onprem.title')}</h2>
        <p className="text-xs text-muted-foreground">{t('desktop.models.onprem.help')}</p>
      </div>

      <section className="flex flex-col gap-3 rounded-2xl border border-border bg-card/60 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <Dot tone={connected ? 'good' : 'neutral'} />
          <span className="break-all text-xs text-muted-foreground">{connected ? t('desktop.models.onprem.connectedTo', { url: status?.base_url ?? '' }) : t('desktop.models.onprem.notConnected')}</span>
          {connected ? <Badge tone="good"><PlugZap className="h-3 w-3" aria-hidden />{t('desktop.models.engines.connected')}</Badge> : null}
        </div>

        <label className="flex flex-col gap-1 text-xs font-medium">
          {t('desktop.models.onprem.url')}
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="http://192.168.1.10:8000/v1"
            spellCheck={false}
            autoComplete="off"
            className="focus-ring h-9 rounded-lg border border-border bg-background px-3 font-mono text-sm font-normal"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium">
          {t('desktop.models.onprem.key')}
          <input
            type="password"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder={keyStored ? t('desktop.models.onprem.keyStored') : t('desktop.models.onprem.keyPlaceholder')}
            spellCheck={false}
            autoComplete="off"
            className="focus-ring h-9 rounded-lg border border-border bg-background px-3 text-sm font-normal"
          />
          <span className="font-normal text-muted-foreground">{t('desktop.models.onprem.keyHelp')}</span>
        </label>

        <div className="flex flex-wrap gap-2">
          <Btn disabled={!url.trim() || busy !== null} onClick={test}>
            {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
            {t('desktop.models.onprem.test')}
          </Btn>
          <Btn variant="primary" disabled={!url.trim() || keyMissing || busy !== null} onClick={connect}>
            {busy === 'connect' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <PlugZap className="h-4 w-4" aria-hidden />}
            {connected ? t('desktop.models.onprem.update') : t('desktop.models.engines.connect')}
          </Btn>
          {connected ? (
            <Btn variant="danger" disabled={busy !== null} onClick={disconnect}>{t('desktop.models.engines.disconnect')}</Btn>
          ) : null}
        </div>
        {err ? <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p> : null}
      </section>

      {shownModels ? (
        <section>
          <h3 className="mb-2 text-sm font-semibold">{t('desktop.models.onprem.found', { n: shownModels.length })}</h3>
          {shownModels.length ? (
            <ul className="flex flex-col gap-1.5">{shownModels.map((m) => <ModelRow key={m.id} m={m} t={t} />)}</ul>
          ) : (
            <p className="text-sm text-muted-foreground">{t('desktop.models.onprem.none')}</p>
          )}
          {connected ? <p className="mt-2 text-[11px] text-muted-foreground">{t('desktop.models.engines.connectedHint')}</p> : null}
        </section>
      ) : null}
    </div>
  )
}
