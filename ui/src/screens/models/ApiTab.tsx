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
 * Used by: ModelsSection.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Check, Copy, Eye, EyeOff, Plus, Trash2 } from 'lucide-react'

import { SettingsGroup } from '@/screens/settings/parts'
import { cn } from '@/lib/cn'
import { errorCode, formatContext, modelsApi, type ApiKeyInfo, type GatewayInfo, type RuntimeStatus } from '../../backend/models/api'
import { HERMES_MIN_CONTEXT, SNIPPETS, type SnippetKind } from './endpointSnippets'
import { Btn, Confirm, FIELD, Notice, Pick, Status, Tabs, type T } from './ui'

const KINDS: SnippetKind[] = ['hermes', 'curl', 'env']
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
      size="icon"
      variant="ghost"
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
      {done ? <Check className="h-4 w-4 text-success" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
      <span className="sr-only">{done ? t('desktop.models.api.copied') : label}</span>
    </Btn>
  )
}

/** One line of the address card: what it is, its value, its button, and a note under them. */
function ValueRow({ label, note, children }: { label: string; note?: string; children: ReactNode }) {
  return (
    <div className="px-6 py-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <span className="w-36 shrink-0 text-sm font-medium">{label}</span>
        <div className="flex min-w-48 flex-1 items-center justify-between gap-2">{children}</div>
      </div>
      {note ? <p className="mt-1 max-w-[70ch] text-[0.93em] leading-snug text-muted-foreground">{note}</p> : null}
    </div>
  )
}

/** A value to copy into another app. */
function Copyable({ value, what, t }: { value: string; what: string; t: T }) {
  return (
    <>
      <code className="min-w-0 truncate font-mono text-sm">{value}</code>
      <CopyBtn text={value} label={t('desktop.models.api.copy', { what })} t={t} />
    </>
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
    <>
      <ValueRow label={t('desktop.models.api.port')} note={editing ? t('desktop.models.api.portHint') : undefined}>
        {editing ? (
          <>
            <input
              inputMode="numeric"
              autoFocus
              value={value}
              onChange={(e) => setValue(e.target.value.replace(/\D/g, '').slice(0, 5))}
              onKeyDown={(e) => { if (e.key === 'Enter') save() }}
              aria-label={t('desktop.models.api.port')}
              className={cn(FIELD, 'w-28 tabular-nums')}
            />
            <span className="flex gap-1">
              <Btn size="sm" variant="ghost" onClick={() => setEditing(false)}>{t('desktop.models.api.portCancel')}</Btn>
              <Btn size="sm" variant="primary" onClick={save} disabled={value.length < 4}>{t('desktop.models.api.portSave')}</Btn>
            </span>
          </>
        ) : (
          <>
            <code className="font-mono text-sm tabular-nums">{info.port ?? '–'}</code>
            <Btn size="sm" variant="ghost" className="-mr-3" onClick={() => { setValue(String(info.preferred_port)); setErr(null); setEditing(true) }}>{t('desktop.models.api.portChange')}</Btn>
          </>
        )}
      </ValueRow>
      {err ? <Notice tone="bad" className="mx-6 mb-4">{err}</Notice> : null}
      {busy ? <Notice tone="warn" className="mx-6 mb-4">{t('desktop.models.api.portBusy', { preferred: info.preferred_port, port: info.port ?? 0 })}</Notice> : null}
    </>
  )
}

/** One key of the list, with show/copy/delete. `secret` is set while the key is revealed. */
function KeyRow({ k, secret, onToggle, onDelete, t }: { k: ApiKeyInfo; secret: string | undefined; onToggle: () => void; onDelete: () => void; t: T }) {
  const toggleLabel = t(secret != null ? 'desktop.models.api.keys.hide' : 'desktop.models.api.keys.show')
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4">
      <div className="min-w-48 flex-1">
        <h3 className="flex flex-wrap items-baseline gap-x-3 text-sm font-semibold">
          {k.name}
          <code className="font-mono text-xs font-normal text-muted-foreground [overflow-wrap:anywhere]">{secret ?? k.hint}</code>
        </h3>
        <p className="mt-1 text-xs text-muted-foreground">
          {t('desktop.models.api.keys.createdAt', { date: when(k.created_at) })} · {k.last_used_at ? t('desktop.models.api.keys.lastUsed', { date: when(k.last_used_at) }) : t('desktop.models.api.keys.neverUsed')}
        </p>
      </div>
      <div className="ml-auto flex gap-1">
        <Btn size="icon" variant="ghost" aria-pressed={secret != null} aria-label={toggleLabel} title={toggleLabel} onClick={onToggle}>
          {secret != null ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
        </Btn>
        <CopyBtn text={secret ?? (() => modelsApi.gatewayKeyReveal(k.id))} label={t('desktop.models.api.copy', { what: k.name })} t={t} />
        <Btn size="icon" variant="ghost" aria-label={t('desktop.models.api.keys.delete')} title={t('desktop.models.api.keys.delete')} onClick={onDelete}><Trash2 className="h-4 w-4" aria-hidden /></Btn>
      </div>
    </div>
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
  const [deleting, setDeleting] = useState<ApiKeyInfo | null>(null)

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
    return error ? <Notice tone="bad">{error}</Notice> : null
  }

  // The command uses the picked key, else the first one.
  const keyFor = info.keys.find((k) => k.id === pickedKey) ?? info.keys[0]
  const conn = info.base_url ? { baseUrl: info.base_url, model: info.alias } : null
  const lowContext = info.model != null && (runtime?.context_tokens ?? 0) < HERMES_MIN_CONTEXT

  return (
    <>
      <SettingsGroup title={t('desktop.models.api.title')} intro={t('desktop.models.api.intro')}>
        <div className="px-6 py-4">
          <Status tone={info.port != null ? 'good' : 'bad'}>{t(info.port != null ? 'desktop.models.api.listening' : 'desktop.models.api.notListening')}</Status>
          <p className="mt-1 text-[0.93em] leading-snug text-muted-foreground">
            {info.model ? t('desktop.models.api.modelRunning', { model: info.model, engine: info.engine ?? '' }) : t('desktop.models.api.noModel')}
          </p>
          {info.listen_error ? <Notice tone="bad" className="mt-3">{info.listen_error}</Notice> : null}
        </div>
        {info.base_url ? <ValueRow label={t('desktop.models.api.baseUrl')}><Copyable value={info.base_url} what={t('desktop.models.api.baseUrl')} t={t} /></ValueRow> : null}
        <ValueRow label={t('desktop.models.api.model')} note={t('desktop.models.api.modelNote')}><Copyable value={info.alias} what={t('desktop.models.api.model')} t={t} /></ValueRow>
        <PortRow info={info} onChanged={setInfo} t={t} />
      </SettingsGroup>

      {error ? <Notice tone="bad" className="mt-6">{error}</Notice> : null}
      {info.keys_error ? <Notice tone="bad" className="mt-6">{t('desktop.models.api.keychain', { error: info.keys_error })}</Notice> : null}

      <SettingsGroup title={t('desktop.models.api.keys.title')} intro={t('desktop.models.api.keys.intro')}>
        <form className="flex flex-wrap gap-2 px-6 py-5" onSubmit={(e) => { e.preventDefault(); create() }}>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={40} placeholder={t('desktop.models.api.keys.namePlaceholder')} aria-label={t('desktop.models.api.keys.namePlaceholder')} className={cn(FIELD, 'min-w-56 flex-1')} />
          <Btn variant="primary" type="submit" disabled={!name.trim()}><Plus className="h-4 w-4" aria-hidden />{t('desktop.models.api.keys.create')}</Btn>
          {justCreated && info.keys.some((k) => k.id === justCreated) ? <p role="status" className="basis-full text-[0.93em] text-success">{t('desktop.models.api.keys.created')}</p> : null}
        </form>
        {info.keys.map((k) => <KeyRow key={k.id} k={k} secret={secrets[k.id]} onToggle={() => toggle(k.id)} onDelete={() => setDeleting(k)} t={t} />)}
      </SettingsGroup>

      <SettingsGroup title={t('desktop.models.api.use.title')}>
        {!conn || !keyFor ? (
          <p className="px-6 py-5 text-sm text-muted-foreground">{t('desktop.models.api.use.noKey')}</p>
        ) : (
          <div className="flex flex-col gap-4 px-6 py-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <Tabs label={t('desktop.models.api.use.title')} value={kind} onChange={setKind} tabs={KINDS.map((k) => ({ id: k, label: t(`desktop.models.api.kind.${k}`) }))} />
              <Pick className="w-56" label={t('desktop.models.api.use.pickKey')} value={keyFor.id} onChange={setPickedKey} options={info.keys.map((k) => ({ value: k.id, label: `${k.name} (${k.hint})` }))} />
            </div>
            <div className="flex items-start gap-1 rounded-2xl bg-foreground/[0.06] py-2 pl-4 pr-2">
              {/* The key is masked on screen; the copy button reads the real one from the shell on click. */}
              <pre className="min-w-0 flex-1 overflow-x-auto py-2 font-mono text-xs leading-relaxed">{SNIPPETS[kind]({ ...conn, apiKey: '' }, true)}</pre>
              <CopyBtn
                text={() => (secrets[keyFor.id] != null ? Promise.resolve(secrets[keyFor.id]!) : modelsApi.gatewayKeyReveal(keyFor.id)).then((apiKey) => SNIPPETS[kind]({ ...conn, apiKey }, false))}
                label={t('desktop.models.api.copy', { what: t(`desktop.models.api.kind.${kind}`) })}
                t={t}
              />
            </div>
            {kind === 'hermes' ? (
              <>
                {lowContext ? <Notice tone="warn">{t('desktop.models.api.use.hermesContext', { ctx: formatContext(runtime?.context_tokens ?? 0) })}</Notice> : null}
                <p className="max-w-[75ch] text-[0.93em] leading-snug text-muted-foreground">{t('desktop.models.api.use.hermesNote')}</p>
              </>
            ) : null}
          </div>
        )}
      </SettingsGroup>

      {deleting ? (
        <Confirm
          danger
          icon={<Trash2 className="h-5 w-5" aria-hidden />}
          title={t('desktop.models.api.keys.delete')}
          body={t('desktop.models.api.keys.confirmDelete', { name: deleting.name })}
          confirm={t('desktop.models.api.keys.confirm')}
          cancel={t('desktop.models.api.keys.cancel')}
          onClose={() => setDeleting(null)}
          onConfirm={() => { remove(deleting.id); setDeleting(null) }}
        />
      ) : null}
    </>
  )
}
