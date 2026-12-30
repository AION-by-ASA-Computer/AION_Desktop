/**
 * Dialog to create or edit one remote model connection, modelled on AION Agents' model settings.
 *
 * Role: the user picks the type (OpenAI, Anthropic, Gemini, OpenAI-Compatible), pastes the API key,
 * types the server address (only needed for OpenAI-Compatible), tests the connection to list the
 * provider's models, picks one, names it and saves. The shell (`models/remote.rs`) does every
 * network call and keeps the key in the OS keychain: the key lives here only while the dialog is
 * open and is dropped as soon as the save succeeds; when editing, an empty key field keeps the
 * stored one. Changing the type, address or key invalidates the last test, so the model list never
 * belongs to different settings than the ones saved. The context window is the one the server declares
 * for the model; the user can lower it but not go above it. Used by: RemoteTab.
 */
import { useEffect, useState } from 'react'
import { CheckCircle2, ChevronDown, Cloud, Loader2 } from 'lucide-react'
import { modelsApi, type RemoteConnection, type RemoteKind, type RemoteTest } from '../../backend/models/api'
import { Checkbox } from '@/components/ui/Checkbox'
import { Switch } from '@/components/ui/Switch'
import { Btn, Dialog, FIELD, Field, Notice, Pick, type T } from './ui'
import {
  DEFAULT_URL, FALLBACK_CONTEXT, FALLBACK_OUTPUT, KIND_LABEL, REMOTE_KINDS, canSave, canTest, formatTokens, isChosenContext, isChosenOutput, limitContext, needsBaseUrl, parseTokens,
  remoteErrorText, resolveParams, suggestName,
} from './remote'

const CONTROL = `${FIELD} w-full`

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
  // Kept apart from the other values: each limit follows the model until the user types one.
  const [contextTouched, setContextTouched] = useState(editing ? isChosenContext(editing) : false)
  const [outputTouched, setOutputTouched] = useState(editing ? isChosenOutput(editing) : false)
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

  // What the server declares for the model in the form: from the last test, else the value saved with
  // the connection as long as it still points to the same model.
  const sameModel = editing !== null && modelId === editing.model_id && baseUrl === (editing.base_url ?? '')
  const declared = test ? test.models.find((m) => m.id === modelId)?.context_window ?? null : sameModel ? editing.model_context : null

  /** Any change to what the test depended on makes its model list stale. */
  const invalidate = () => setTest(null)

  /** Fills the advanced fields for a model (provider data first, then a guess from its id) unless edited by hand. */
  const applyParams = (id: string, found: RemoteTest['models'][number] | undefined) => {
    const p = resolveParams(kind, id, found)
    const tokens = contextTouched ? limitContext(parseTokens(context), found?.context_window ?? null) : p.context_window
    setContext(tokens ? String(tokens) : '')
    if (!outputTouched) setMaxOutput(p.max_output_tokens ? String(p.max_output_tokens) : '')
    if (advancedTouched) return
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

  /**
   * The address and limits to save. A server saved without a test is asked now, so its model does not
   * end up with an unknown context. An unreachable one is saved as typed: it may just be switched off.
   */
  const settingsToSave = async () => {
    const typed = parseTokens(context)
    const asTyped = { base_url: baseUrl.trim() || null, context_window: limitContext(typed, declared), model_context: declared, max_output_tokens: parseTokens(maxOutput) }
    if (test || declared || !needsBaseUrl(kind)) return asTyped
    try {
      const r = await modelsApi.remoteTest(kind, asTyped.base_url, apiKey.trim() || null, editing?.id ?? null)
      const model = r.models.find((m) => m.id === modelId.trim())
      const found = model?.context_window ?? null
      return {
        base_url: r.base_url,
        context_window: limitContext(contextTouched || !found ? typed : null, found),
        model_context: found,
        max_output_tokens: outputTouched ? asTyped.max_output_tokens : model?.max_output_tokens ?? asTyped.max_output_tokens,
      }
    } catch {
      return asTyped
    }
  }

  const save = () => {
    setBusy('save')
    setErr(null)
    settingsToSave()
      .then((settings) => modelsApi
      .remoteSave({
        id: editing?.id ?? null,
        kind,
        display_name: displayName.trim(),
        model_id: modelId.trim(),
        ...settings,
        api_key: apiKey.trim() || null,
        reasoning,
        vision,
        enabled,
      }))
      .then(() => {
        // The key is now in the keychain: do not keep it in the WebView's memory.
        setApiKey('')
        onSaved()
      })
      .catch((e) => setErr(remoteErrorText(e, t)))
      .finally(() => setBusy(null))
  }

  // Where the context comes from: the user must be able to tell a value read from the model from one to check.
  const contextHint = declared
    ? t('desktop.models.remote.dialog.contextMax', { n: declared.toLocaleString() })
    : test
      ? t('desktop.models.remote.dialog.contextUnknown', { n: formatTokens(FALLBACK_CONTEXT) })
      : needsBaseUrl(kind)
        ? t('desktop.models.remote.dialog.contextNeedsTest')
        : undefined

  const title = t(editing ? 'desktop.models.remote.dialog.editTitle' : 'desktop.models.remote.dialog.addTitle')
  return (
    <Dialog
      icon={<Cloud className="h-5 w-5" aria-hidden />}
      title={title}
      closeLabel={t('desktop.models.remote.close')}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>{t('desktop.models.remote.cancel')}</Btn>
          <Btn variant="primary" disabled={!canSave(form) || busy !== null} onClick={save}>
            {busy === 'save' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {t(busy === 'save' ? 'desktop.models.remote.dialog.saving' : 'desktop.models.remote.dialog.save')}
          </Btn>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        <Field label={t('desktop.models.remote.dialog.type')}>
          <Pick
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
            <Pick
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

        <details open={advancedOpen} onToggle={(e) => setAdvancedOpen(e.currentTarget.open)} className="group">
          <summary className="focus-ring flex cursor-pointer list-none items-center gap-2 rounded-lg text-sm font-medium [&::-webkit-details-marker]:hidden">
            <ChevronDown className="h-4 w-4 -rotate-90 transition-transform group-open:rotate-0" aria-hidden />
            {t('desktop.models.remote.dialog.advanced')}
            <span className="font-normal text-muted-foreground">{t('desktop.models.remote.dialog.advancedAuto')}</span>
          </summary>
          <div className="mt-4 grid gap-x-4 gap-y-5 sm:grid-cols-2">
          <Field label={t('desktop.models.remote.dialog.context')} hint={contextHint}>
            <input
              inputMode="numeric"
              value={context}
              onChange={(e) => { setContextTouched(e.target.value.trim() !== ''); setContext(e.target.value) }}
              // Checked on leaving the field, not while typing. Emptying it goes back to the model's own.
              onBlur={() => { const n = limitContext(parseTokens(context), declared); setContext(n ? String(n) : '') }}
              className={CONTROL}
            />
          </Field>
          <Field label={t('desktop.models.remote.dialog.maxOutput')} hint={test && !maxOutput ? t('desktop.models.remote.dialog.maxOutputUnknown', { n: formatTokens(FALLBACK_OUTPUT) }) : undefined}>
            <input
              inputMode="numeric"
              value={maxOutput}
              onChange={(e) => { setOutputTouched(e.target.value.trim() !== ''); setMaxOutput(e.target.value) }}
              className={CONTROL}
            />
          </Field>
          <Checkbox checked={reasoning} onChange={edited(setReasoning)} label={t('desktop.models.remote.dialog.reasoning')} />
          <Checkbox checked={vision} onChange={edited(setVision)} label={t('desktop.models.remote.dialog.vision')} />
          </div>
        </details>

        {/* A switch with a state-dependent explanation: the user must understand that this decides
            whether the model is offered in the chat's model picker. */}
        <div className="rounded-2xl bg-foreground/[0.05] px-4 py-3.5">
          <Switch
            checked={enabled}
            onChange={setEnabled}
            label={t('desktop.models.remote.dialog.active')}
            description={enabled ? t('desktop.models.remote.dialog.activeOn') : t('desktop.models.remote.dialog.activeOff')}
          />
        </div>

        {err ? <Notice tone="bad">{err}</Notice> : null}
      </div>
    </Dialog>
  )
}
