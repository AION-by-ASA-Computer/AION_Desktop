/**
 * Provider keys screen: one row per LLM provider with its state (configured or not), a password
 * field to save a key and a button to delete it.
 *
 * Security: keys go from the field straight to the shell (`provider_key_set`), which stores them
 * in the OS keychain. The field is cleared right after saving and the UI can never read a key
 * back: the shell only reports a configured flag. Rendered by `App` at `/settings/providers`, inside `MainShell`.
 */
import { useCallback, useEffect, useState } from 'react'
import {
  providerKeyDelete,
  providerKeySet,
  providerKeysStatus,
  type KeyChange,
  type ProviderKeyStatus,
} from '@/data/adapters/pi/shell'
import { useT } from '@/i18n/use-t'

/** Display names; the ids are the shell's fixed provider list (src-tauri/src/secrets.rs). */
const PROVIDER_LABELS: Record<string, string> = {
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  gemini: 'Google Gemini',
  openrouter: 'OpenRouter',
  mistral: 'Mistral',
  groq: 'Groq',
  xai: 'xAI',
  deepseek: 'DeepSeek',
}

/** One provider row; owns its own key field so a half-typed key is never shared between rows. */
function ProviderRow({ provider, onChanged }: { provider: ProviderKeyStatus; onChanged: (message: string) => void }) {
  const t = useT()
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)

  /** Run a keychain change, report the outcome and clear the field whatever happens. */
  const run = async (action: () => Promise<KeyChange>, success: (c: KeyChange) => string) => {
    setBusy(true)
    try {
      const change = await action()
      onChanged(success(change))
    } catch (err) {
      onChanged(t('desktop.providers.error', { error: String(err instanceof Error ? err.message : err) }))
    } finally {
      setKey('')
      setBusy(false)
    }
  }

  return (
    <li className="flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-card/60 px-4 py-3">
      <div className="w-40 shrink-0">
        <div className="text-sm font-medium">{PROVIDER_LABELS[provider.id] ?? provider.id}</div>
        <div className={provider.configured ? 'text-xs text-emerald-600 dark:text-emerald-400' : 'text-xs text-muted-foreground'}>
          {provider.configured ? t('desktop.providers.configured') : t('desktop.providers.notConfigured')}
        </div>
      </div>
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={key}
        onChange={(e) => setKey(e.target.value)}
        placeholder={t('desktop.providers.keyPlaceholder')}
        className="focus-ring min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm"
      />
      <button
        type="button"
        disabled={busy || key.trim() === ''}
        onClick={() =>
          void run(() => providerKeySet(provider.id, key), (c) =>
            c.restarted ? t('desktop.providers.savedRestarted') : t('desktop.providers.savedPending'),
          )
        }
        className="focus-ring rounded-lg bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground disabled:opacity-40"
      >
        {t('desktop.providers.save')}
      </button>
      {provider.configured ? (
        <button
          type="button"
          disabled={busy}
          onClick={() => void run(() => providerKeyDelete(provider.id), () => t('desktop.providers.deleted'))}
          className="focus-ring rounded-lg border border-border px-3 py-1.5 text-sm disabled:opacity-40"
        >
          {t('desktop.providers.delete')}
        </button>
      ) : null}
    </li>
  )
}

/** The provider keys page. */
export default function ProviderKeys() {
  const t = useT()
  const [providers, setProviders] = useState<ProviderKeyStatus[]>([])
  const [message, setMessage] = useState<string | null>(null)

  /** Re-read the configured flags from the shell. */
  const refresh = useCallback(async () => {
    try {
      setProviders(await providerKeysStatus())
    } catch (err) {
      setMessage(t('desktop.providers.error', { error: String(err) }))
    }
  }, [t])

  // Initial load. Written as a promise chain with a cancel flag so state is only set after the
  // shell answers (never synchronously in the effect body) and not after unmount.
  useEffect(() => {
    let cancelled = false
    providerKeysStatus()
      .then((list) => {
        if (!cancelled) setProviders(list)
      })
      .catch((err) => {
        if (!cancelled) setMessage(t('desktop.providers.error', { error: String(err) }))
      })
    return () => {
      cancelled = true
    }
  }, [t])

  return (
    // The shell does not scroll its content: the page owns its scroll area.
    <div className="h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl px-4 py-8">
        <h1 className="text-xl font-semibold">{t('desktop.providers.title')}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{t('desktop.providers.intro')}</p>
        {message ? (
          <p role="status" className="mt-4 rounded-lg bg-muted px-3 py-2 text-sm">
            {message}
          </p>
        ) : null}
        <ul className="mt-6 flex flex-col gap-2">
          {providers.map((p) => (
            <ProviderRow
              key={p.id}
              provider={p}
              onChanged={(m) => {
                setMessage(m)
                void refresh()
              }}
            />
          ))}
        </ul>
      </div>
    </div>
  )
}
