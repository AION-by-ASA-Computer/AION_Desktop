/**
 * Dialog to create or edit one remote model connection, modelled on AION Agents' model settings.
 *
 * Role: the user picks the type (OpenAI, Anthropic, Gemini, OpenAI-Compatible), pastes the API key,
 * types the server address (only needed for OpenAI-Compatible), tests the connection to list the
 * provider's models, picks one, names it and saves. The shell (`models/remote.rs`) does every
 * network call and keeps the key in the OS keychain: the key lives here only while the dialog is
 * open and is dropped as soon as the save succeeds; when editing, an empty key field keeps the
 * stored one. Changing the type, address or key invalidates the last test, so the model list never
 * belongs to different settings than the ones saved. Used by: RemoteTab.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { CheckCircle2, Loader2, X } from 'lucide-react'
import { modelsApi, type RemoteConnection, type RemoteKind, type RemoteTest } from '../../backend/models/api'
import { useT } from '@/i18n/use-t'
import { Select } from '@/components/ui/Select'
import { Checkbox } from '@/components/ui/Checkbox'
import { Switch } from '@/components/ui/Switch'
import { Btn } from './ui'
import {
  DEFAULT_URL, KIND_LABEL, REMOTE_KINDS, canSave, canTest, formatTokens, needsBaseUrl, parseTokens, remoteErrorText, resolveParams, suggestName,
} from './remote'

type T = ReturnType<typeof useT>

const CONTROL = 'focus-ring h-9 w-full rounded-lg border border-border bg-background px-3 text-sm font-normal'

/** A labelled form row with an optional explanation underneath. */
function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium">
      {label}
      {children}
      {hint ? <span className="text-[11px] font-normal text-muted-foreground">{hint}</span> : null}
    </label>
  )
}

/**
 * @param editing the connection being edited, or null to create one
 * @param presetKind type preselected when creating (the "pick a model for my saved key" flow)
 * @param keyStored an old key of `presetKind` waits in the keychain: the key field may stay empty
 * @param onSaved called with the saved list after the shell stored everything
 */
export function RemoteConnectionDialog({ editing, presetKind, keyStored, onClose, onSaved, t }: {
  editing: RemoteConnection | null
  presetKind?: RemoteKind
  keyStored?: boolean
  onClose: () => void
  onSaved: () => void
  t: T
}) {
  const [kind, setKind] = useState<RemoteKind>(editing?.kind ?? presetKind ?? 'openai')
  const [baseUrl, setBaseUrl] = useState(editing?.base_url ?? '')
  const [apiKey, setApiKey] = useState('')
  const [modelId, setModelId] = useState(editing?.model_id ?? '')
  const [displayName, setDisplayName] = useState(editing?.display_name ?? '')
  // The name follows the model until the user types their own.
  const [nameTouched, setNameTouched] = useState(Boolean(editing))
  // Once the user edits an advanced value by hand, picking another model no longer overwrites it.
  const [advancedTouched, setAdvancedTouched] = useState(Boolean(editing))
  const [context, setContext] = useState(editing?.context_window ? String(editing.context_window) : '')
  const [maxOutput, setMaxOutput] = useState(editing?.max_output_tokens ? String(editing.max_output_tokens) : '')
  const [reasoning, setReasoning] = useState(editing?.reasoning ?? false)
  const [vision, setVision] = useState(editing?.vision ?? false)
  const [enabled, setEnabled] = useState(editing?.enabled ?? true)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [test, setTest] = useState<RemoteTest | null>(null)
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [err, setErr] = useState<string | null>(null)

  // A stored key exists when editing a connection that has one, or when an old key is waiting.
  const keyAlreadyStored = Boolean(editing?.key_configured) || Boolean(keyStored && !editing)
  const form = { kind, baseUrl, apiKey, modelId, displayName, keyAlreadyStored }

  // Close on Escape, like any dialog.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  /** Any change to what the test depended on makes its model list stale. */
  const invalidate = () => setTest(null)

  /** Fills the advanced fields for a model (provider data first, then a guess from its id) unless edited by hand. */
  const applyParams = (id: string, found: RemoteTest['models'][number] | undefined) => {
    if (advancedTouched) return
    const p = resolveParams(kind, id, found)
    setContext(p.context_window ? String(p.context_window) : '')
    setMaxOutput(p.max_output_tokens ? String(p.max_output_tokens) : '')
    setReasoning(p.reasoning)
    setVision(p.vision)
  }

  /** Picks a model: suggests its name and fills the advanced parameters automatically. */
  const pickModel = (id: string, from: RemoteTest | null = test) => {
    setModelId(id)
    const m = from?.models.find((x) => x.id === id)
    if (m && !nameTouched) setDisplayName(suggestName(m))
    applyParams(id, m)
  }

  /** Marks an advanced field as hand-edited so automatic filling stops overriding it. */
  const edited = <V,>(set: (v: V) => void) => (v: V) => { setAdvancedTouched(true); set(v) }

  const runTest = () => {
    setBusy('test')
    setErr(null)
    modelsApi
      .remoteTest(kind, baseUrl.trim() || null, apiKey.trim() || null, editing?.id ?? null)
      .then((r) => {
        setTest(r)
        // The shell may have added `/v1`: show the address that really works.
        if (needsBaseUrl(kind)) setBaseUrl(r.base_url)
        // Keep the current model when the provider still lists it, else offer the first one
        // (an edited connection keeps its model even if it is no longer listed).
        const keep = r.models.some((m) => m.id === modelId)
        const chosen = keep || (editing && modelId) ? modelId : r.models[0]?.id
        // Always (re)fill the model's parameters from this answer, unless the user edited them by hand.
        if (chosen) pickModel(chosen, r)
        // Show what was filled in: the section is collapsed until the first successful test.
        setAdvancedOpen(true)
      })
      .catch((e) => setErr(remoteErrorText(e, t)))
      .finally(() => setBusy(null))
  }

  const save = () => {
    setBusy('save')
    setErr(null)
    modelsApi
      .remoteSave({
        id: editing?.id ?? null,
        kind,
        display_name: displayName.trim(),
        model_id: modelId.trim(),
        base_url: baseUrl.trim() || null,
        api_key: apiKey.trim() || null,
        context_window: parseTokens(context),
        max_output_tokens: parseTokens(maxOutput),
        reasoning,
        vision,
        enabled,
      })
      .then(() => {
        // The key is now in the keychain: do not keep it in the WebView's memory.
        setApiKey('')
        onSaved()
      })
      .catch((e) => setErr(remoteErrorText(e, t)))
      .finally(() => setBusy(null))
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={editing ? t('desktop.models.remote.dialog.editTitle') : t('desktop.models.remote.dialog.addTitle')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-full w-full max-w-lg flex-col gap-4 overflow-y-auto rounded-2xl border border-border bg-background p-5 shadow-xl">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold">{editing ? t('desktop.models.remote.dialog.editTitle') : t('desktop.models.remote.dialog.addTitle')}</h2>
          <Btn variant="ghost" size="sm" onClick={onClose} aria-label={t('desktop.models.remote.close')}><X className="h-4 w-4" aria-hidden /></Btn>
        </div>

        <Field label={t('desktop.models.remote.dialog.type')}>
          <Select
            value={kind}
            disabled={Boolean(editing)}
            onChange={(k) => { setKind(k as RemoteKind); invalidate() }}
            options={REMOTE_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
          />
        </Field>

        <Field label={t('desktop.models.remote.dialog.key')} hint={t('desktop.models.remote.dialog.keyHelp')}>
          <input
            type="password"
            value={apiKey}
            onChange={(e) => { setApiKey(e.target.value); invalidate() }}
            placeholder={keyAlreadyStored ? t('desktop.models.remote.dialog.keyStored') : kind === 'openai_compatible' ? t('desktop.models.remote.dialog.keyOptionalPlaceholder') : t('desktop.models.remote.dialog.keyPlaceholder')}
            spellCheck={false}
            autoComplete="off"
            className={CONTROL}
          />
        </Field>

        <Field
          label={needsBaseUrl(kind) ? t('desktop.models.remote.dialog.url') : t('desktop.models.remote.dialog.urlOptional')}
          hint={needsBaseUrl(kind) ? undefined : t('desktop.models.remote.dialog.urlHelp')}
        >
          <input
            type="url"
            value={baseUrl}
            onChange={(e) => { setBaseUrl(e.target.value); invalidate() }}
            placeholder={DEFAULT_URL[kind]}
            spellCheck={false}
            autoComplete="off"
            className={`${CONTROL} font-mono`}
          />
        </Field>

        <div className="flex flex-wrap items-center gap-3">
          <Btn disabled={!canTest(form) || busy !== null} onClick={runTest}>
            {busy === 'test' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <CheckCircle2 className="h-4 w-4" aria-hidden />}
            {t('desktop.models.remote.dialog.test')}
          </Btn>
          <span className="text-xs text-muted-foreground">
            {test ? t('desktop.models.remote.dialog.testOk', { ms: test.latency_ms, n: test.models.length }) : t('desktop.models.remote.dialog.testNeeded')}
          </span>
        </div>

        <Field label={t('desktop.models.remote.dialog.model')} hint={test && test.models.length === 0 ? t('desktop.models.remote.dialog.modelManualHelp') : undefined}>
          {test && test.models.length > 0 ? (
            <Select
              mono
              value={modelId}
              onChange={(id) => pickModel(id)}
              placeholder={t('desktop.models.remote.dialog.modelPick')}
              options={[
                // Keep an edited connection's model selectable even when the provider no longer lists it.
                ...(modelId && !test.models.some((m) => m.id === modelId) ? [{ value: modelId, label: modelId }] : []),
                ...test.models.map((m) => ({ value: m.id, label: m.id })),
              ]}
            />
          ) : (
            <input
              value={modelId}
              onChange={(e) => { setModelId(e.target.value); if (!nameTouched) setDisplayName(suggestName({ id: e.target.value, display_name: null })); applyParams(e.target.value, undefined) }}
              placeholder={t('desktop.models.remote.dialog.modelManual')}
              spellCheck={false}
              autoComplete="off"
              className={`${CONTROL} font-mono`}
            />
          )}
        </Field>

        <Field label={t('desktop.models.remote.dialog.name')} hint={t('desktop.models.remote.dialog.nameHelp')}>
          <input
            value={displayName}
            onChange={(e) => { setDisplayName(e.target.value); setNameTouched(true) }}
            maxLength={80}
            className={CONTROL}
          />
        </Field>

        <details open={advancedOpen} onToggle={(e) => setAdvancedOpen(e.currentTarget.open)} className="rounded-xl border border-border/70 p-3">
          <summary className="cursor-pointer text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t('desktop.models.remote.dialog.advanced')} · {t('desktop.models.remote.dialog.advancedAuto')}</summary>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label={t('desktop.models.remote.dialog.context')} hint={context && parseTokens(context) ? formatTokens(parseTokens(context) ?? 0) : undefined}>
            <input inputMode="numeric" value={context} onChange={(e) => edited(setContext)(e.target.value)} className={CONTROL} />
          </Field>
          <Field label={t('desktop.models.remote.dialog.maxOutput')}>
            <input inputMode="numeric" value={maxOutput} onChange={(e) => edited(setMaxOutput)(e.target.value)} className={CONTROL} />
          </Field>
          <Checkbox checked={reasoning} onChange={edited(setReasoning)} label={t('desktop.models.remote.dialog.reasoning')} />
          <Checkbox checked={vision} onChange={edited(setVision)} label={t('desktop.models.remote.dialog.vision')} />
          </div>
        </details>

        {/* A switch with a state-dependent explanation: the user must understand that this decides
            whether the model is offered in the chat's model picker. */}
        <div className="rounded-xl border border-border/70 p-3">
          <Switch
            checked={enabled}
            onChange={setEnabled}
            label={t('desktop.models.remote.dialog.active')}
            description={enabled ? t('desktop.models.remote.dialog.activeOn') : t('desktop.models.remote.dialog.activeOff')}
          />
        </div>

        {err ? <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{err}</p> : null}

        <div className="flex justify-end gap-2">
          <Btn onClick={onClose}>{t('desktop.models.remote.cancel')}</Btn>
          <Btn variant="primary" disabled={!canSave(form) || busy !== null} onClick={save}>
            {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {busy === 'save' ? t('desktop.models.remote.dialog.saving') : t('desktop.models.remote.dialog.save')}
          </Btn>
        </div>
      </div>
    </div>
  )
}
