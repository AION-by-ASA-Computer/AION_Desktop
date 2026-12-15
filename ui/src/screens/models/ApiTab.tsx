/**
 * "API" tab: the stable local endpoint other apps connect to, and the keys that unlock it.
 *
 * Role: the engines start on a random port with a random key at every run, which would force the
 * user to reconfigure every app each time. The shell therefore exposes one fixed address (the
 * gateway, `src-tauri/src/models/gateway.rs`) that forwards to whichever model is running, and
 * this tab is its control panel: the URL and the stable model name to copy, the port, one API key
 * per app (create, show, copy, delete) and ready-made commands for Hermes, curl and SDKs.
 *
 * Secrets: the key list carries no secret. A key's value is read from the shell only when the
 * user presses Show or Copy (or just created it); it stays in this component's state until the
 * key is hidden or deleted. The keys themselves live in the OS keychain.
 * Used by: ModelsPage.
 */
import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Check, Copy, Eye, EyeOff, KeyRound, Plus, Trash2 } from 'lucide-react'
import { errorCode, formatContext, modelsApi, type ApiKeyInfo, type GatewayInfo, type RuntimeStatus } from '../../backend/models/api'
import { useDesktopT } from '../../i18n/desktop'
import { cn } from '@/lib/cn'
import { HERMES_MIN_CONTEXT, SNIPPETS, type SnippetKind } from './endpointSnippets'
import { Badge, Btn, Dot } from './ui'

type T = ReturnType<typeof useDesktopT>

const KINDS: SnippetKind[] = ['hermes', 'curl', 'env']
/** Same look as the other inputs of the Models screens. */
const INPUT = 'focus-ring h-9 min-w-0 rounded-lg border border-border bg-background px-3 text-sm'

/** Seconds since the epoch as a short local date and time. */
const when = (secs: number) => new Date(secs * 1000).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })

/**
 * Copy button that shows a check for a moment. `text` may be a function because the secret is
 * only fetched at the moment of the click.
 */
function CopyBtn({ text, label, t }: { text: string | (() => Promise<string>); label: string; t: T }) {
  const [done, setDone] = useState(false)
  return (
    <Btn
      size="sm"
      variant="ghost"
      className="h-7 shrink-0 px-2"
      aria-label={label}
      title={label}
      onClick={() => {
        void Promise.resolve(typeof text === 'function' ? text() : text)
          .then((value) => navigator.clipboard?.writeText(value))
          .then(() => {
            setDone(true)
            setTimeout(() => setDone(false), 1500)
          })
          .catch(() => undefined)
      }}
    >
      {done ? <Check className="h-3.5 w-3.5 text-success" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      <span className="sr-only">{done ? t('desktop.models.api.copied') : label}</span>
    </Btn>
  )
}

/** A labelled, copyable value (URL, model name). */
function ValueRow({ label, value, note, t }: { label: string; value: string; note?: string; t: T }) {
  return (
    <div>
      <div className="flex items-center gap-2">
        <span className="w-24 shrink-0 text-xs text-muted-foreground">{label}</span>
        <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-2 py-1 font-mono text-xs">{value}</code>
        <CopyBtn text={value} label={t('desktop.models.api.copy', { what: label })} t={t} />
      </div>
      {note ? <p className="ml-26 mt-1 pl-0.5 text-[11px] text-muted-foreground">{note}</p> : null}
    </div>
  )
}

/** Port line: shows the address in use and lets the user move the endpoint to another port. */
function PortRow({ info, onChanged, t }: { info: GatewayInfo; onChanged: (i: GatewayInfo) => void; t: T }) {
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState('')
  const [err, setErr] = useState<string | null>(null)
  const busy = info.port != null && info.port !== info.preferred_port

  const save = () => {
    setErr(null)
    modelsApi.gatewaySetPort(Number(value)).then((i) => { onChanged(i); setEditing(false) }).catch((e) => setErr(errorCode(e).text))
  }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <span className="w-24 shrink-0 text-xs text-muted-foreground">{t('desktop.models.api.port')}</span>
        {editing ? (
          <>
            <input
              inputMode="numeric"
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 5))}
              onKeyDown={(e) => { if (e.key === 'Enter') save() }}
              aria-label={t('desktop.models.api.port')}
              className={cn(INPUT, 'h-8 w-24 tabular-nums')}
            />
            <Btn size="sm" variant="primary" onClick={save} disabled={value.length < 4}>{t('desktop.models.api.portSave')}</Btn>
            <Btn size="sm" variant="ghost" onClick={() => setEditing(false)}>{t('desktop.models.api.portCancel')}</Btn>
          </>
        ) : (
          <>
            <code className="rounded-md bg-muted px-2 py-1 font-mono text-xs tabular-nums">{info.port ?? '—'}</code>
            <Btn size="sm" variant="ghost" onClick={() => { setValue(String(info.preferred_port)); setErr(null); setEditing(true) }}>{t('desktop.models.api.portChange')}</Btn>
          </>
        )}
      </div>
      {editing ? <p className="ml-26 mt-1 text-[11px] text-muted-foreground">{t('desktop.models.api.portHint')}</p> : null}
      {err ? <p role="alert" className="mt-1 text-xs text-destructive">{err}</p> : null}
      {busy ? <p role="status" className="mt-1 text-xs text-warning">{t('desktop.models.api.portBusy', { preferred: info.preferred_port, port: info.port ?? 0 })}</p> : null}
    </div>
  )
}

/** One key of the list, with show/copy/delete. `secret` is set while the key is revealed. */
function KeyRow({ k, secret, onToggle, onDelete, t }: { k: ApiKeyInfo; secret: string | undefined; onToggle: () => void; onDelete: () => void; t: T }) {
  const [confirm, setConfirm] = useState(false)
  return (
    <li className="rounded-lg border border-border bg-background px-3 py-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <KeyRound className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="text-sm font-medium">{k.name}</span>
        <code className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">{secret ?? k.hint}</code>
        <Btn size="sm" variant="ghost" className="h-7 px-2" aria-pressed={secret != null} aria-label={t(secret != null ? 'desktop.models.api.keys.hide' : 'desktop.models.api.keys.show')} title={t(secret != null ? 'desktop.models.api.keys.hide' : 'desktop.models.api.keys.show')} onClick={onToggle}>
          {secret != null ? <EyeOff className="h-3.5 w-3.5" aria-hidden /> : <Eye className="h-3.5 w-3.5" aria-hidden />}
        </Btn>
        <CopyBtn text={secret ?? (() => modelsApi.gatewayKeyReveal(k.id))} label={t('desktop.models.api.copy', { what: k.name })} t={t} />
        <Btn size="sm" variant="danger" className="h-7 px-2" aria-label={t('desktop.models.api.keys.delete')} title={t('desktop.models.api.keys.delete')} onClick={() => setConfirm(true)}>
          <Trash2 className="h-3.5 w-3.5" aria-hidden />
        </Btn>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">
        {t('desktop.models.api.keys.createdAt', { date: when(k.created_at) })} · {k.last_used_at ? t('desktop.models.api.keys.lastUsed', { date: when(k.last_used_at) }) : t('desktop.models.api.keys.neverUsed')}
      </p>
      {confirm ? (
        <div role="alertdialog" aria-label={t('desktop.models.api.keys.delete')} className="mt-2 flex flex-wrap items-center gap-2 rounded-md bg-destructive/10 px-2.5 py-2 text-xs text-destructive">
          <span className="min-w-0 flex-1">{t('desktop.models.api.keys.confirmDelete', { name: k.name })}</span>
          <Btn size="sm" variant="danger" className="border border-destructive/40" onClick={() => { setConfirm(false); onDelete() }}>{t('desktop.models.api.keys.confirm')}</Btn>
          <Btn size="sm" variant="ghost" onClick={() => setConfirm(false)}>{t('desktop.models.api.keys.cancel')}</Btn>
        </div>
      ) : null}
    </li>
  )
}

/** The API tab. `runtime` is only used to refresh the "model running" line and to warn about short contexts. */
export function ApiTab({ runtime, t }: { runtime: RuntimeStatus | null; t: T }) {
  const [info, setInfo] = useState<GatewayInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Secrets read on demand, by key id. Dropped when a key is hidden or deleted.
  const [secrets, setSecrets] = useState<Record<string, string>>({})
  const [name, setName] = useState('')
  const [justCreated, setJustCreated] = useState<string | null>(null)
  const [kind, setKind] = useState<SnippetKind>('hermes')
  const [pickedKey, setPickedKey] = useState<string | null>(null)

  const refresh = useCallback(() => modelsApi.gatewayInfo().then((i) => { setInfo(i); setError(null) }).catch((e) => setError(errorCode(e).text)), [])

  // Load on open and whenever the running model changes, so the "model running" line is current.
  useEffect(() => { void refresh() }, [refresh, runtime?.state, runtime?.model_id])

  const create = () => {
    if (!name.trim()) return
    modelsApi.gatewayKeyCreate(name).then((k) => {
      setSecrets((s) => ({ ...s, [k.id]: k.key }))
      setJustCreated(k.id)
      setPickedKey(k.id)
      setName('')
      return refresh()
    }).catch((e) => setError(errorCode(e).text))
  }

  const toggle = (id: string) => {
    if (secrets[id] != null) {
      setSecrets(({ [id]: _drop, ...rest }) => rest)
      return
    }
    modelsApi.gatewayKeyReveal(id).then((v) => setSecrets((s) => ({ ...s, [id]: v }))).catch((e) => setError(errorCode(e).text))
  }

  const remove = (id: string) => {
    modelsApi.gatewayKeyDelete(id).then(() => {
      setSecrets(({ [id]: _drop, ...rest }) => rest)
      if (pickedKey === id) setPickedKey(null)
      return refresh()
    }).catch((e) => setError(errorCode(e).text))
  }

  if (!info) {
    return error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null
  }

  // The command uses the picked key, else the first one.
  const keyFor = info.keys.find((k) => k.id === pickedKey) ?? info.keys[0]
  const conn = info.base_url ? { baseUrl: info.base_url, model: info.alias } : null
  const lowContext = info.model != null && (runtime?.context_tokens ?? 0) < HERMES_MIN_CONTEXT

  return (
    <div className="flex flex-col gap-5">
      {error ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p> : null}
      {info.keys_error ? <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{t('desktop.models.api.keychain', { error: info.keys_error })}</p> : null}

      <section className="rounded-2xl border border-border bg-card/60 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-semibold">{t('desktop.models.api.title')}</h2>
          <Badge tone={info.port != null ? 'good' : 'bad'}><Dot tone={info.port != null ? 'good' : 'bad'} />{t(info.port != null ? 'desktop.models.api.listening' : 'desktop.models.api.notListening')}</Badge>
          {info.model ? <Badge tone="info">{t('desktop.models.api.modelRunning', { model: info.model, engine: info.engine ?? '' })}</Badge> : null}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">{t('desktop.models.api.intro')}</p>
        {info.listen_error ? <p role="alert" className="mt-2 text-xs text-destructive">{info.listen_error}</p> : null}
        {!info.model ? <p className="mt-2 rounded-md bg-muted px-2.5 py-1.5 text-xs text-muted-foreground">{t('desktop.models.api.noModel')}</p> : null}
        <div className="mt-3 flex flex-col gap-2">
          {info.base_url ? <ValueRow label={t('desktop.models.api.baseUrl')} value={info.base_url} t={t} /> : null}
          <ValueRow label={t('desktop.models.api.model')} value={info.alias} note={t('desktop.models.api.modelNote')} t={t} />
          <PortRow info={info} onChanged={setInfo} t={t} />
        </div>
      </section>

      <section className="rounded-2xl border border-border bg-card/60 p-4">
        <h2 className="text-sm font-semibold">{t('desktop.models.api.keys.title')}</h2>
        <p className="mt-1 text-xs text-muted-foreground">{t('desktop.models.api.keys.intro')}</p>
        <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); create() }}>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={t('desktop.models.api.keys.namePlaceholder')} aria-label={t('desktop.models.api.keys.namePlaceholder')} className={cn(INPUT, 'w-64 max-w-full')} />
          <Btn variant="primary" type="submit" disabled={!name.trim()}><Plus className="h-4 w-4" aria-hidden />{t('desktop.models.api.keys.create')}</Btn>
        </form>
        {justCreated && info.keys.some((k) => k.id === justCreated) ? <p role="status" className="mt-2 text-xs text-success">{t('desktop.models.api.keys.created')}</p> : null}
        {info.keys.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">{t('desktop.models.api.keys.empty')}</p>
        ) : (
          <ul className="mt-3 flex flex-col gap-2">
            {info.keys.map((k) => <KeyRow key={k.id} k={k} secret={secrets[k.id]} onToggle={() => toggle(k.id)} onDelete={() => remove(k.id)} t={t} />)}
          </ul>
        )}
      </section>

      <section className="rounded-2xl border border-border bg-card/60 p-4">
        <h2 className="text-sm font-semibold">{t('desktop.models.api.use.title')}</h2>
        {!conn || !keyFor ? (
          <p className="mt-2 text-xs text-muted-foreground">{t('desktop.models.api.use.noKey')}</p>
        ) : (
          <div className="mt-3 flex flex-col gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs text-muted-foreground" htmlFor="api-key-pick">{t('desktop.models.api.use.pickKey')}</label>
              <select id="api-key-pick" className={cn(INPUT, 'h-8 py-0 text-xs')} value={keyFor.id} onChange={(e) => setPickedKey(e.target.value)}>
                {info.keys.map((k) => <option key={k.id} value={k.id}>{k.name} ({k.hint})</option>)}
              </select>
            </div>
            <div role="tablist" className="flex gap-1">
              {KINDS.map((k) => (
                <button key={k} role="tab" type="button" aria-selected={kind === k} onClick={() => setKind(k)} className={cn('focus-ring rounded-md px-2.5 py-1 text-xs font-medium transition', kind === k ? 'bg-foreground/10 text-foreground' : 'text-muted-foreground hover:text-foreground')}>
                  {t(`desktop.models.api.kind.${k}`)}
                </button>
              ))}
            </div>
            <div className="flex items-start gap-2">
              {/* The key is masked on screen; the copy button reads the real one from the shell on click. */}
              <pre className="min-w-0 flex-1 overflow-x-auto rounded-md bg-muted p-2 font-mono text-[11px] leading-relaxed">{SNIPPETS[kind]({ ...conn, apiKey: '' }, true)}</pre>
              <CopyBtn
                text={() => (secrets[keyFor.id] != null ? Promise.resolve(secrets[keyFor.id]) : modelsApi.gatewayKeyReveal(keyFor.id)).then((apiKey) => SNIPPETS[kind]({ ...conn, apiKey }, false))}
                label={t('desktop.models.api.copy', { what: t(`desktop.models.api.kind.${kind}`) })}
                t={t}
              />
            </div>
            {kind === 'hermes' ? (
              <>
                <p className="text-[11px] text-muted-foreground">{t('desktop.models.api.use.hermesNote')}</p>
                {lowContext ? (
                  <p role="alert" className="flex items-start gap-2 rounded-md bg-warning/10 px-2 py-1.5 text-[11px] text-warning">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                    {t('desktop.models.api.use.hermesContext', { ctx: formatContext(runtime?.context_tokens ?? 0) })}
                  </p>
                ) : null}
              </>
            ) : null}
          </div>
        )}
      </section>
    </div>
  )
}
