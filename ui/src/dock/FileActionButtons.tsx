/**
 * "Apri" (open with the system app) and "Scarica" (save a copy) icon buttons for one chat file.
 *
 * Role: the single implementation of the two file actions of the dock, shared by the file preview
 * header (`FilePreview.tsx`) and the file rows of the artifacts panel (`ArtifactsPanel.tsx`).
 * Why it exists: the desktop WebView ignores `<a download>` links, so "Scarica" must go through
 * the shell's native save dialog (`FilesPort.saveCopy` → `files_save_copy`); since the app runs on
 * the user's computer, "Apri" hands the file straight to Word/Preview/Excel (`FilesPort.openExternal`).
 * The memory adapter (browser preview, tests) has neither, so "Scarica" falls back to a plain
 * download link there and "Apri" is hidden.
 */
import { useState, type MouseEvent } from 'react'
import { DownloadIcon, ExternalLink } from 'lucide-react'
import { useData } from '@/data/data-context'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { canOpenExternally } from './preview/file-kind'

type Props = {
  conversationId: string
  /** Chat-relative path of the file (`uploads/...` or `workspace/...`). */
  relativePath: string
  /** File name proposed by the fallback download link. */
  name: string
  /**
   * URL for the fallback `<a download>` when the files port has no native save (memory adapter).
   * Without it and without `saveCopy` the download button is shown disabled.
   */
  fallbackUrl?: string
  /** Classes of each icon button (the callers have different sizes/hover rules). */
  buttonClassName: string
  /** Icon size in px. */
  iconSize?: number
  /** Tooltip of the disabled download button (e.g. "file not available"). */
  unavailableTitle?: string
}

/** Which action failed last, to colour its button and explain it in the tooltip. */
type Failure = 'open' | 'save' | null

/** Open/download buttons of one chat file; clicks never reach the row underneath. */
export function FileActionButtons({
  conversationId,
  relativePath,
  name,
  fallbackUrl,
  buttonClassName,
  iconSize = 14,
  unavailableTitle,
}: Props) {
  const t = useT()
  const { files } = useData()
  const [failed, setFailed] = useState<Failure>(null)
  const [saving, setSaving] = useState(false)

  const openExternal = files.openExternal
  const saveCopy = files.saveCopy
  // The shell refuses non-documents anyway; hiding the button avoids offering a dead action.
  const canOpen = openExternal !== null && canOpenExternally(relativePath)

  /** Keep the click on the button: rows of the panel open the preview on click. */
  const stop = (e: MouseEvent) => e.stopPropagation()

  const open = (e: MouseEvent) => {
    stop(e)
    if (!openExternal) return
    setFailed(null)
    void openExternal(conversationId, relativePath).catch(() => setFailed('open'))
  }

  // Closing the dialog resolves null: not an error, nothing to show.
  const save = (e: MouseEvent) => {
    stop(e)
    if (!saveCopy || saving) return
    setFailed(null)
    setSaving(true)
    void saveCopy(conversationId, relativePath)
      .catch(() => setFailed('save'))
      .finally(() => setSaving(false))
  }

  const openTitle = failed === 'open' ? t('dock.file.open_external_failed') : t('dock.file.open_external')
  const saveTitle = failed === 'save' ? t('dock.file.save_failed') : t('khub_file.download')

  return (
    <>
      {canOpen ? (
        <button
          type="button"
          className={cn(buttonClassName, failed === 'open' && 'text-destructive')}
          aria-label={openTitle}
          title={openTitle}
          onClick={open}
        >
          <ExternalLink size={iconSize} />
        </button>
      ) : null}
      {saveCopy ? (
        <button
          type="button"
          className={cn(buttonClassName, failed === 'save' && 'text-destructive')}
          aria-label={saveTitle}
          title={saveTitle}
          disabled={saving}
          onClick={save}
        >
          <DownloadIcon size={iconSize} />
        </button>
      ) : fallbackUrl ? (
        <a
          href={fallbackUrl}
          download={name}
          className={buttonClassName}
          aria-label={t('khub_file.download')}
          title={t('khub_file.download')}
          onClick={stop}
        >
          <DownloadIcon size={iconSize} />
        </a>
      ) : (
        <button type="button" disabled className={buttonClassName} title={unavailableTitle} onClick={stop}>
          <DownloadIcon size={iconSize} />
        </button>
      )}
    </>
  )
}
