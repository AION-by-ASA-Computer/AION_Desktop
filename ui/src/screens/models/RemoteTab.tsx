/**
 * "Remote" tab: the models that run elsewhere (OpenAI, Anthropic Claude, Google Gemini, or any
 * OpenAI-compatible server) and how to connect them.
 *
 * Role: replaces the former On-Premise tab, Cloud tab and "Manage keys" page, which told the same
 * story in three places. Each connection is one model with its own key; the list shows them with
 * edit / delete actions, "Add connection" opens [`RemoteConnectionDialog`], and keys saved by the
 * old keys screen show up as a notice asking which model to use with them. The shell
 * (`src-tauri/src/models/remote.rs`) holds the state and the keys (OS keychain): this component
 * never sees a key, only whether one is stored. Used by: ModelsPage.
 */
import { useCallback, useEffect, useState } from 'react'
import { Brain, Cloud, Eye, Pencil, Plus, Trash2 } from 'lucide-react'
import { errorCode, modelsApi, type RemoteConnection, type RemoteKind, type RemoteStatus } from '../../backend/models/api'
import { useT } from '@/i18n/use-t'
import { RemoteConnectionDialog } from './RemoteConnectionDialog'
import { KIND_LABEL, formatTokens, remoteErrorText } from './remote'
import { Badge, Btn, Dot } from './ui'

type T = ReturnType<typeof useT>

/** What the dialog is opened for: a new connection (optionally for an old key's type) or an edit. */
type DialogState = { editing: RemoteConnection | null; presetKind?: RemoteKind; keyStored?: boolean } | null

/** One connection of the list. */
function ConnectionRow({ c, onEdit, onDelete, busy, t }: {
  c: RemoteConnection
  onEdit: () => void
  onDelete: () => void
  busy: boolean
  t: T
}) {
  // Deleting asks first: it also removes the key from the keychain.
  const [confirm, setConfirm] = useState(false)
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-border bg-card/60 px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <Dot tone={c.enabled ? 'good' : 'neutral'} />
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{c.display_name}</span>
        <Badge tone={c.enabled ? 'good' : 'neutral'}>{c.enabled ? t('desktop.models.remote.enabled') : t('desktop.models.remote.disabled')}</Badge>
        {!c.key_configured ? <Badge tone="warn">{t('desktop.models.remote.noKey')}</Badge> : null}
        <Btn variant="ghost" size="sm" disabled={busy} onClick={onEdit} aria-label={`${t('desktop.models.remote.edit')} ${c.display_name}`}><Pencil className="h-4 w-4" aria-hidden /></Btn>
        <Btn variant="ghost" size="sm" disabled={busy} onClick={() => setConfirm(true)} aria-label={`${t('desktop.models.remote.delete')} ${c.display_name}`}><Trash2 className="h-4 w-4" aria-hidden /></Btn>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{KIND_LABEL[c.kind]}</span>
        <span aria-hidden>·</span>
        <span className="break-all font-mono">{c.model_id}</span>
        {c.base_url ? <span className="break-all font-mono">· {c.base_url}</span> : null}
        {c.context_window ? <Badge>{t('desktop.models.remote.context', { n: formatTokens(c.context_window) })}</Badge> : null}
        {c.reasoning ? <Badge tone="info"><Brain className="h-3 w-3" aria-hidden />{t('desktop.models.remote.reasoning')}</Badge> : null}
        {c.vision ? <Badge tone="info"><Eye className="h-3 w-3" aria-hidden />{t('desktop.models.remote.vision')}</Badge> : null}
      </div>
      {confirm ? (
        <div role="alertdialog" className="flex flex-wrap items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs">
          <span className="flex-1">{t('desktop.models.remote.confirmDelete', { name: c.display_name })}</span>
          <Btn size="sm" onClick={() => setConfirm(false)}>{t('desktop.models.remote.cancel')}</Btn>
          <Btn size="sm" variant="danger" disabled={busy} onClick={onDelete}>{t('desktop.models.remote.confirmYes')}</Btn>
        </div>
      ) : null}
    </li>
  )
}

export function RemoteTab({ t }: { t: T }) {
  const [status, setStatus] = useState<RemoteStatus | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const reload = useCallback(() => {
    modelsApi.remoteList().then(setStatus).catch((e) => setErr(errorCode(e).text))
  }, [])
  useEffect(reload, [reload])

  /** Runs a shell change (delete, remove key) with the busy flag and a translated error. */
  const run = (p: Promise<RemoteStatus>) => {
    setBusy(true)
    setErr(null)
    p.then(setStatus).catch((e) => setErr(remoteErrorText(e, t))).finally(() => setBusy(false))
  }

  const connections = status?.connections ?? []

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold"><Cloud className="h-4 w-4" aria-hidden />{t('desktop.models.remote.title')}</h2>
          <p className="text-xs text-muted-foreground">{t('desktop.models.remote.help')}</p>
        </div>
        <Btn variant="primary" onClick={() => setDialog({ editing: null })}><Plus className="h-4 w-4" aria-hidden />{t('desktop.models.remote.add')}</Btn>
      </div>

      {err ? <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p> : null}

      {/* Keys saved by the old "Manage keys" page: they have no model yet. */}
      {(status?.legacy_keys ?? []).map((k) => {
        const kind = k as RemoteKind
        return (
          <section key={k} className="flex flex-col gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3">
            <p className="text-sm font-medium">{t('desktop.models.remote.legacy.title', { kind: KIND_LABEL[kind] })}</p>
            <p className="text-xs text-muted-foreground">{t('desktop.models.remote.legacy.help')}</p>
            <div className="flex gap-2">
              <Btn size="sm" variant="primary" disabled={busy} onClick={() => setDialog({ editing: null, presetKind: kind, keyStored: true })}>{t('desktop.models.remote.legacy.choose')}</Btn>
              <Btn size="sm" variant="danger" disabled={busy} onClick={() => run(modelsApi.remoteLegacyRemove(kind))}>{t('desktop.models.remote.legacy.remove')}</Btn>
            </div>
          </section>
        )
      })}

      {status && connections.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border px-4 py-8 text-center">
          <p className="text-sm font-medium">{t('desktop.models.remote.emptyTitle')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('desktop.models.remote.emptyHelp')}</p>
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {connections.map((c) => (
            <ConnectionRow key={c.id} c={c} busy={busy} t={t} onEdit={() => setDialog({ editing: c })} onDelete={() => run(modelsApi.remoteDelete(c.id))} />
          ))}
        </ul>
      )}

      {dialog ? (
        <RemoteConnectionDialog
          editing={dialog.editing}
          presetKind={dialog.presetKind}
          keyStored={dialog.keyStored}
          t={t}
          onClose={() => setDialog(null)}
          onSaved={() => { setDialog(null); reload() }}
        />
      ) : null}
    </div>
  )
}
