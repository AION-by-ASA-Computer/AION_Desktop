/**
 * Dialog to add one MCP server by hand (name + pasted JSON), the first version of "add an MCP".
 *
 * Role: the shell turns the typed server into a plugin holding only an `.mcp.json` and stages it, so the
 * server goes through the same preview, warnings and agent choice as any imported plugin (servers come only
 * from plugins). This dialog only collects the input and hands the resulting preview to `PluginsPage`.
 * Used by: `PluginsPage`.
 */
import { useState } from 'react'
import { Loader2, Server } from 'lucide-react'

import { ModalShell, fieldCls, primaryBtn, secondaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { ImportPreview } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { pluginErrorText } from './plugin-form'

export function AddMcpDialog({
  onStaged,
  onClose,
}: {
  /** Called with the staged preview; the caller closes this dialog and opens the import preview. */
  onStaged: (preview: ImportPreview) => void
  onClose: () => void
}) {
  const t = useT()
  const { plugins } = useData()
  const [name, setName] = useState('')
  const [config, setConfig] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      onStaged(await plugins.importMcp(name.trim(), config))
    } catch (err) {
      setError(pluginErrorText(err, t))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      wide
      icon={<Server className="h-5 w-5" aria-hidden />}
      title={t('desktop.plugins.addMcp')}
      subtitle={t('desktop.plugins.addMcpSubtitle')}
      closeLabel={t('myProfilesPage.cancel')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <button type="button" className={secondaryBtn} onClick={onClose} disabled={busy}>
            {t('myProfilesPage.cancel')}
          </button>
          <button type="button" className={primaryBtn} onClick={() => void submit()} disabled={busy || !name.trim() || !config.trim()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {t('desktop.plugins.addMcpContinue')}
          </button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          {t('desktop.plugins.mcpName')}
          <input className={fieldCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="github" autoFocus />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t('desktop.plugins.mcpConfig')}
          <textarea
            className={`${fieldCls} h-40 font-mono text-xs`}
            value={config}
            onChange={(e) => setConfig(e.target.value)}
            placeholder={'{"url": "https://example.com/mcp"}'}
            spellCheck={false}
          />
        </label>
        <p className="text-xs text-muted-foreground">{t('desktop.plugins.mcpConfigHint')}</p>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </ModalShell>
  )
}
