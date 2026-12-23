/**
 * "What it can do" form of a connector: the command that starts its server and the permissions asked for at sign-in.
 *
 * Role: shows the exact texts in force, always editable, with shortcuts to allow writing (Microsoft) and a way back
 * to the defaults. Two consequences are spelled out because they are easy to miss: writing lets agents
 * act on the account, asking first only as the plugin's rule says (`PluginPermission.tsx`); and new
 * permissions must also be added to the company app and need a new sign-in.
 * Used by: `ConnectorSetup.tsx`, which owns the stored values.
 */
import { Loader2, RotateCcw, TriangleAlert } from 'lucide-react'
import { useState } from 'react'

import { Switch } from '@/components/ui/Switch'
import type { PluginConfigValue, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { accessOf, accessUpdate, withWriting, writes, type Access, type WriteArea } from './connector-access'
import { barBtn, saveBtn } from './reader-parts'

/** The "allow writing" switches, in display order. */
const WRITE_AREAS: WriteArea[] = ['mail', 'other']

/** Rows that show the whole text, with one free for adding a line. */
const rowsOf = (text: string) => text.split('\n').length + 1

/** Multi-line monospaced input: commands and permission lists are too long for one line. */
const areaCls =
  'focus-ring block w-full resize-y rounded-xl border border-border bg-background px-3 py-2.5 font-mono text-[12.5px] leading-relaxed text-foreground outline-none [overflow-wrap:anywhere] transition-colors focus:border-foreground/40'

/**
 * The form, without its card: the caller puts the guide in the same one.
 *
 * @param stored saved values of the plugin's settings
 * @param onSave stores the changes; resolves to an error text, or null when saved
 */
export function ConnectorAccess({
  plugin,
  stored,
  onSave,
}: {
  plugin: PluginInfo
  stored: Record<string, PluginConfigValue>
  onSave: (values: Record<string, string | null>) => Promise<string | null>
}) {
  const t = useT()
  const fields = plugin.configFields
  const saved = accessOf(fields, stored)
  /** What the user is typing; null while it is what is saved. */
  const [draft, setDraft] = useState<Access | null>(null)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null)
  const access = draft ?? saved
  const changes = accessUpdate(fields, stored, access)
  const dirty = Object.keys(changes).length > 0
  const defaults = accessOf(fields, {})
  const isDefault = Object.keys(accessUpdate(fields, {}, access)).length === 0
  const edit = (next: Access) => {
    setDraft(next)
    setMessage(null)
  }

  const save = async () => {
    setSaving(true)
    setMessage(null)
    const error = await onSave(changes)
    setSaving(false)
    if (error) return setMessage({ error: true, text: error })
    setDraft(null)
    setMessage({ error: false, text: t('scopes' in changes ? 'desktop.plugins.connector.accessSavedScopes' : 'desktop.plugins.configSaved') })
  }

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      {access.command !== null ? (
        <div className="border-b border-border px-5 py-4">
          <div className="space-y-4">
            {WRITE_AREAS.map((area) => (
              <Switch
                key={area}
                checked={writes(access, area)}
                onChange={(on) => edit(withWriting(access, area, on))}
                label={t(`desktop.plugins.connector.write_${area}Title`)}
                description={t(`desktop.plugins.connector.write_${area}Hint`)}
              />
            ))}
          </div>
          {WRITE_AREAS.some((area) => writes(access, area)) ? (
            <p className="mt-3 flex max-w-[68ch] items-start gap-2 text-[13px] leading-relaxed text-amber-800 dark:text-amber-200">
              <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
              {t('desktop.plugins.connector.writeWarning')}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="space-y-5 px-5 py-5">
        {access.command !== null ? (
          <div>
            <label htmlFor="connector-command" className="text-[13px] font-medium">
              {t('desktop.plugins.connector.commandLabel')}
            </label>
            <p id="connector-command-hint" className="mb-2 text-xs text-muted-foreground">
              {t('desktop.plugins.connector.commandHint')}
            </p>
            <textarea id="connector-command" aria-describedby="connector-command-hint" rows={rowsOf(access.command)} spellCheck={false} value={access.command} onChange={(e) => edit({ ...access, command: e.target.value })} className={areaCls} />
          </div>
        ) : null}
        <div>
          <label htmlFor="connector-scopes" className="text-[13px] font-medium">
            {t('desktop.plugins.connector.scopesLabel')}
          </label>
          <p id="connector-scopes-hint" className="mb-2 text-xs text-muted-foreground">
            {t('desktop.plugins.connector.scopesHint')}
          </p>
          <textarea id="connector-scopes" aria-describedby="connector-scopes-hint" rows={rowsOf(access.scopes)} spellCheck={false} value={access.scopes} onChange={(e) => edit({ ...access, scopes: e.target.value })} className={areaCls} />
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <button type="submit" disabled={saving || !dirty} className={saveBtn}>
            {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
            {t('desktop.plugins.configSave')}
          </button>
          {isDefault ? null : (
            <button type="button" onClick={() => edit(defaults)} className={barBtn}>
              <RotateCcw className="h-3.5 w-3.5" aria-hidden />
              {t('desktop.plugins.connector.accessReset')}
            </button>
          )}
          {message ? (
            <p role={message.error ? 'alert' : 'status'} className={message.error ? 'min-w-0 flex-1 basis-[240px] text-[13px] text-destructive' : 'min-w-0 flex-1 basis-[240px] text-[13px] text-muted-foreground'}>
              {message.text}
            </p>
          ) : null}
        </div>
      </div>
    </form>
  )
}
