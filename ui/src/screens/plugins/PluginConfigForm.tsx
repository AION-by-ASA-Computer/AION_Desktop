/**
 * Settings form of a plugin: the values its MCP servers need (API keys, folders, options).
 *
 * Role: renders one input per `configFields` entry of the plugin and saves through `plugins.configSet`.
 * A sensitive field is a password input that never shows the stored secret: the shell only says whether one is
 * set, and leaving the input empty keeps it. Normal fields show the stored value (or the default). Required
 * fields with nothing yet are flagged, because a server that lacks one does not start. Used by:
 * `PluginReader.tsx` (plugin view), only for plugins that declare fields.
 */
import { Loader2 } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'

import { useData } from '@/data/data-context'
import type { PluginConfigField, PluginConfigValue, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { configUpdate, missingRequired, pluginErrorText } from './plugin-form'

/** Shared look of the text inputs. */
const inputCls =
  'focus-ring h-9 w-full rounded-xl border border-border/80 bg-background px-3 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-zinc-400 dark:border-white/15 dark:bg-black/40'

/** One input; the control depends on the kind of field (`boolean` is a checkbox, the rest a text input). */
function FieldInput({
  field,
  stored,
  draft,
  onDraft,
}: {
  field: PluginConfigField
  stored: PluginConfigValue | undefined
  draft: string | undefined
  onDraft: (value: string) => void
}) {
  const t = useT()
  const id = `plugin-config-${field.key}`
  if (field.kind === 'boolean') {
    const checked = (draft ?? stored?.value ?? field.default ?? 'false') === 'true'
    return <input id={id} type="checkbox" checked={checked} onChange={(e) => onDraft(String(e.target.checked))} className="h-4 w-4" />
  }
  if (field.sensitive) {
    return (
      <input
        id={id}
        type="password"
        autoComplete="off"
        value={draft ?? ''}
        onChange={(e) => onDraft(e.target.value)}
        placeholder={stored?.set ? t('desktop.plugins.configKeep') : t('desktop.plugins.configSecretEmpty')}
        className={inputCls}
      />
    )
  }
  return (
    <input
      id={id}
      type={field.kind === 'number' ? 'number' : 'text'}
      value={draft ?? stored?.value ?? ''}
      onChange={(e) => onDraft(e.target.value)}
      placeholder={field.default ?? ''}
      className={inputCls}
    />
  )
}

export function PluginConfigForm({ plugin }: { plugin: PluginInfo }) {
  const t = useT()
  const { plugins } = useData()
  const [stored, setStored] = useState<Record<string, PluginConfigValue> | null>(null)
  const [draft, setDraft] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const fields = plugin.configFields

  const load = useCallback(() => {
    plugins
      .configGet(plugin.id)
      .then((view) => setStored(view))
      .catch((err: unknown) => setMessage({ kind: 'error', text: pluginErrorText(err, t) }))
  }, [plugins, plugin.id, t])
  useEffect(load, [load])

  if (fields.length === 0) return null
  const changes = stored ? configUpdate(fields, stored, draft) : {}
  const missing = stored ? missingRequired(fields, stored) : []

  const save = async () => {
    setSaving(true)
    setMessage(null)
    try {
      await plugins.configSet(plugin.id, changes)
      setDraft({})
      load()
      setMessage({ kind: 'ok', text: t('desktop.plugins.configSaved') })
    } catch (err) {
      setMessage({ kind: 'error', text: pluginErrorText(err, t) })
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="mt-7">
      <h3 className="mb-1 text-sm font-semibold">{t('desktop.plugins.configTitle')}</h3>
      <p className="mb-3 max-w-[68ch] text-xs text-muted-foreground">{t('desktop.plugins.configHint')}</p>
      {missing.length > 0 ? <p className="mb-3 text-xs text-amber-800 dark:text-amber-200">{t('desktop.plugins.configMissing')}</p> : null}
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
        className="max-w-[560px] space-y-3"
      >
        {fields.map((field) => (
          <div key={field.key} className="space-y-1">
            <label htmlFor={`plugin-config-${field.key}`} className="flex flex-wrap items-baseline gap-x-2 text-[13px] font-medium">
              {field.title || field.key}
              {field.required ? <span className="text-[11px] font-normal text-muted-foreground">{t('desktop.plugins.configRequired')}</span> : null}
              {field.sensitive && stored?.[field.key]?.set ? <span className="text-[11px] font-normal text-emerald-700 dark:text-emerald-300">{t('desktop.plugins.configSecretSet')}</span> : null}
            </label>
            {field.description ? <p className="text-xs text-muted-foreground">{field.description}</p> : null}
            <FieldInput field={field} stored={stored?.[field.key]} draft={draft[field.key]} onDraft={(value) => setDraft((d) => ({ ...d, [field.key]: value }))} />
          </div>
        ))}
        <div className="flex items-center gap-3 pt-1">
          <button
            type="submit"
            disabled={saving || stored === null || Object.keys(changes).length === 0}
            className="focus-ring inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] bg-primary px-3 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            {t('desktop.plugins.configSave')}
          </button>
          {message ? (
            <span role={message.kind === 'error' ? 'alert' : 'status'} className={message.kind === 'error' ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>
              {message.text}
            </span>
          ) : null}
        </div>
      </form>
    </section>
  )
}
