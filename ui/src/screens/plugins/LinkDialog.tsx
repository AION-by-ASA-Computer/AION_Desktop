/**
 * Dialog to install a plugin from a pasted GitHub link.
 *
 * Role: collects the link (`owner/repo`, a repository URL, or a folder URL such as
 * `https://github.com/acme/tools/tree/main/plugins/foo`) and asks the shell to download it
 * (`plugins.linkInspect`): the shell turns the branch into its current commit, downloads exactly that commit and
 * stages the folder. The resulting preview goes back to `PluginsPage`, which opens the usual import dialog, so
 * nothing is installed before the user confirms. Used by: `PluginsPage`.
 */
import { useState } from 'react'
import { FolderGit2, Loader2 } from 'lucide-react'

import { ModalShell, fieldCls, primaryBtn, secondaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { ImportPreview } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { pluginErrorText } from './plugin-form'

export function LinkDialog({
  onStaged,
  onClose,
}: {
  /** Called with the staged preview; the caller closes this dialog and opens the import preview. */
  onStaged: (preview: ImportPreview) => void
  onClose: () => void
}) {
  const t = useT()
  const { plugins } = useData()
  const [link, setLink] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      onStaged(await plugins.linkInspect(link.trim()))
    } catch (err) {
      setError(pluginErrorText(err, t))
      setBusy(false)
    }
  }

  return (
    <ModalShell
      wide
      icon={<FolderGit2 className="h-5 w-5" aria-hidden />}
      title={t('desktop.plugins.linkTitle')}
      subtitle={t('desktop.plugins.linkSubtitle')}
      closeLabel={t('myProfilesPage.cancel')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <>
          <button type="button" className={secondaryBtn} onClick={onClose} disabled={busy}>
            {t('myProfilesPage.cancel')}
          </button>
          <button type="button" className={primaryBtn} onClick={() => void submit()} disabled={busy || !link.trim()}>
            {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
            {busy ? t('desktop.plugins.linkDownloading') : t('desktop.plugins.addMcpContinue')}
          </button>
        </>
      }
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          if (link.trim() && !busy) void submit()
        }}
      >
        <label className="flex flex-col gap-1 text-sm">
          {t('desktop.plugins.linkLabel')}
          <input
            className={fieldCls}
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://github.com/owner/repo/tree/main/plugins/name"
            spellCheck={false}
            autoFocus
          />
        </label>
        <p className="text-xs text-muted-foreground">{t('desktop.plugins.linkHint')}</p>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </form>
    </ModalShell>
  )
}
