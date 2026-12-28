/**
 * "Remote" tab: the models that run elsewhere (OpenAI, Anthropic Claude, Google Gemini, or any
 * OpenAI-compatible server) and how to connect them.
 *
 * Role: replaces the former On-Premise tab, Cloud tab and "Manage keys" page, which told the same
 * story in three places. Each connection is one model with its own key; the list shows them with
 * edit / delete actions, "Add connection" opens [`RemoteConnectionDialog`], and keys saved by the
 * old keys screen show up as a notice asking which model to use with them. The shell
 * (`src-tauri/src/models/remote.rs`) holds the state and the keys (OS keychain): this component
 * never sees a key, only whether one is stored. Used by: ModelsSection.
 */
import { useCallback, useEffect, useState } from 'react'
import { Pencil, Plus, Trash2 } from 'lucide-react'

import { EntryGlyph } from '@/screens/plugins/PluginGlyph'
import { SettingsGroup } from '@/screens/settings/parts'
import { errorCode, modelsApi, type RemoteConnection, type RemoteKind, type RemoteStatus } from '../../backend/models/api'
import { RemoteConnectionDialog } from './RemoteConnectionDialog'
import { KIND_LABEL, formatTokens, remoteErrorText } from './remote'
import { Badge, Btn, Confirm, Facts, Notice, Status, type T } from './ui'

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
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
      <EntryGlyph name={KIND_LABEL[c.kind]} />
      <div className="min-w-48 flex-1">
        <h3 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm font-semibold">
          <span className="[overflow-wrap:anywhere]">{c.display_name}</span>
          <Status tone={c.enabled ? 'good' : 'neutral'}>{t(c.enabled ? 'desktop.models.remote.enabled' : 'desktop.models.remote.disabled')}</Status>
          {!c.key_configured ? <Badge tone="warn">{t('desktop.models.remote.noKey')}</Badge> : null}
        </h3>
        <Facts
          items={[
            KIND_LABEL[c.kind],
            !!c.context_window && t('desktop.models.remote.context', { n: formatTokens(c.context_window) }),
            c.reasoning && t('desktop.models.remote.reasoning'),
            c.vision && t('desktop.models.remote.vision'),
          ]}
        />
        <p className="mt-1 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{c.model_id}{c.base_url ? ` · ${c.base_url}` : ''}</p>
      </div>
      <div className="ml-auto flex gap-1">
        <Btn variant="ghost" size="icon" disabled={busy} onClick={onEdit} aria-label={`${t('desktop.models.remote.edit')} ${c.display_name}`} title={t('desktop.models.remote.edit')}><Pencil className="h-4 w-4" aria-hidden /></Btn>
        <Btn variant="ghost" size="icon" disabled={busy} onClick={onDelete} aria-label={`${t('desktop.models.remote.delete')} ${c.display_name}`} title={t('desktop.models.remote.delete')}><Trash2 className="h-4 w-4" aria-hidden /></Btn>
      </div>
    </div>
  )
}

export function RemoteTab({ t }: { t: T }) {
  const [status, setStatus] = useState<RemoteStatus | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  // Deleting asks first: it also removes the key from the keychain.
  const [deleting, setDeleting] = useState<RemoteConnection | null>(null)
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
    <>
      <SettingsGroup
        title={t('desktop.models.remote.title')}
        intro={t('desktop.models.remote.help')}
        action={<Btn variant="primary" onClick={() => setDialog({ editing: null })}><Plus className="h-4 w-4" aria-hidden />{t('desktop.models.remote.add')}</Btn>}
      >
        {/* Keys saved by the old "Manage keys" page: they have no model yet. */}
        {(status?.legacy_keys ?? []).map((k) => {
          const kind = k as RemoteKind
          return (
            <div key={k} className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 px-6 py-5">
              <div className="min-w-56 flex-1">
                <Status tone="warn">{t('desktop.models.remote.legacy.title', { kind: KIND_LABEL[kind] })}</Status>
                <p className="mt-1 text-[0.93em] leading-snug text-muted-foreground">{t('desktop.models.remote.legacy.help')}</p>
              </div>
              <div className="flex flex-wrap gap-1">
                <Btn size="sm" variant="danger" disabled={busy} onClick={() => run(modelsApi.remoteLegacyRemove(kind))}>{t('desktop.models.remote.legacy.remove')}</Btn>
                <Btn size="sm" disabled={busy} onClick={() => setDialog({ editing: null, presetKind: kind, keyStored: true })}>{t('desktop.models.remote.legacy.choose')}</Btn>
              </div>
            </div>
          )
        })}
        {status && connections.length === 0 ? (
          <div className="px-6 py-10 text-center">
            <p className="text-sm font-semibold">{t('desktop.models.remote.emptyTitle')}</p>
            <p className="mx-auto mt-1 max-w-[48ch] text-[0.93em] leading-snug text-muted-foreground">{t('desktop.models.remote.emptyHelp')}</p>
          </div>
        ) : null}
        {connections.map((c) => <ConnectionRow key={c.id} c={c} busy={busy} t={t} onEdit={() => setDialog({ editing: c })} onDelete={() => setDeleting(c)} />)}
      </SettingsGroup>
      {err ? <Notice tone="bad" className="mt-4">{err}</Notice> : null}

      {deleting ? (
        <Confirm
          danger
          icon={<Trash2 className="h-5 w-5" aria-hidden />}
          title={t('desktop.models.remote.deleteTitle')}
          body={t('desktop.models.remote.confirmDelete', { name: deleting.display_name })}
          confirm={t('desktop.models.remote.confirmYes')}
          cancel={t('desktop.models.remote.cancel')}
          onClose={() => setDeleting(null)}
          onConfirm={() => { run(modelsApi.remoteDelete(deleting.id)); setDeleting(null) }}
        />
      ) : null}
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
    </>
  )
}
