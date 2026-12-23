/**
 * What an MCP server of an installed plugin runs or calls, and the editor to change it.
 *
 * Role: the plugin's own command (from AION's catalog, a marketplace or a folder) is only the starting point: the
 * user may edit the command line of a local server or the address of a remote one. The shell keeps the change apart
 * from the plugin's files (`src-tauri/src/plugins/launch.rs`), so "Reset to original parameters" can always bring
 * back what the plugin declares; the button is always there, disabled while nothing was changed.
 * Used by: `McpServerList.tsx`, for every server of a plugin that does not ship with the app.
 */
import { Loader2, Pencil, RotateCcw } from 'lucide-react'
import { useId, useState } from 'react'

import { useData } from '@/data/data-context'
import type { McpServerInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { multiLine, oneLine } from './command-text'
import { pluginErrorText } from './plugin-form'
import { barBtn, saveBtn } from './reader-parts'

/** Read-only command or address. */
export function LaunchText({ text }: { text: string }) {
  return <code className="block max-w-full overflow-x-auto whitespace-pre rounded-[10px] bg-foreground/[0.05] px-3 py-[7px] font-mono text-[12px] leading-[18px]">{multiLine(text)}</code>
}

/** `onChanged` runs after a change was saved; the caller reads the plugin again. */
export function ServerLaunch({ pluginId, server, onChanged }: { pluginId: string; server: McpServerInfo; onChanged: () => void }) {
  const t = useT()
  const { plugins } = useData()
  const id = useId()
  /** The text being edited; null while reading. */
  const [draft, setDraft] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const local = server.transport === 'stdio'
  const customised = server.original !== undefined

  /** `null` goes back to the plugin's own command. */
  const save = async (text: string | null) => {
    setBusy(true)
    setError(null)
    try {
      await plugins.setLaunch(pluginId, server.name, text)
      setDraft(null)
      onChanged()
    } catch (err) {
      // The draft stays, so the user can correct it.
      setError(pluginErrorText(err, t))
    } finally {
      setBusy(false)
    }
  }

  const reset = (
    <button type="button" disabled={busy || !customised} onClick={() => void save(null)} className={barBtn}>
      <RotateCcw className="h-3.5 w-3.5" aria-hidden />
      {t('desktop.plugins.launch.reset')}
    </button>
  )

  return (
    <div className="mt-3">
      {draft === null ? (
        // The buttons sit next to the command, and go under it when it needs the width.
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1 basis-[340px]">
            <LaunchText text={server.target} />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null)
                setDraft(local ? multiLine(server.target) : server.target)
              }}
              className={barBtn}
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden />
              {t(local ? 'desktop.plugins.launch.editCommand' : 'desktop.plugins.launch.editUrl')}
            </button>
            {reset}
          </div>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void save(local ? oneLine(draft) : draft.trim())
          }}
        >
          <label htmlFor={id} className="block text-xs font-semibold">
            {t(local ? 'desktop.plugins.launch.commandLabel' : 'desktop.plugins.launch.urlLabel')}
          </label>
          <textarea
            id={id}
            autoFocus
            spellCheck={false}
            rows={local ? Math.min(10, Math.max(3, draft.split('\n').length + 1)) : 2}
            value={draft}
            disabled={busy}
            aria-invalid={error !== null}
            aria-describedby={`${id}-hint`}
            onChange={(e) => setDraft(e.target.value)}
            className={cn('focus-ring mt-1.5 block w-full resize-y rounded-lg border bg-background px-2.5 py-2 font-mono text-[12px] leading-relaxed', error ? 'border-destructive/60' : 'border-border')}
          />
          <p id={`${id}-hint`} className="mt-1.5 max-w-[72ch] text-xs leading-relaxed text-muted-foreground">
            {t(local ? 'desktop.plugins.launch.commandHint' : 'desktop.plugins.launch.urlHint')}
          </p>
          <div className="mt-2.5 flex flex-wrap items-center gap-2">
            <button type="submit" disabled={busy || draft.trim() === ''} className={saveBtn}>
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              {t('myProfilesPage.save')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError(null)
                setDraft(null)
              }}
              className={barBtn}
            >
              {t('myProfilesPage.cancel')}
            </button>
            {reset}
          </div>
        </form>
      )}
      {error ? (
        <p role="alert" className="mt-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}
      {server.original !== undefined ? (
        <details className="mt-2 text-xs text-muted-foreground">
          <summary className="focus-ring w-fit cursor-pointer rounded">{t(server.originalUpdated ? 'desktop.plugins.launch.originalUpdated' : 'desktop.plugins.launch.original')}</summary>
          <div className="mt-1.5">
            <LaunchText text={server.original} />
          </div>
        </details>
      ) : null}
    </div>
  )
}
