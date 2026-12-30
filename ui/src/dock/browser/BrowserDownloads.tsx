/**
 * Downloads strip of the Browser panel.
 *
 * The agent browser runs headless, so Chrome has no download bar of its own: the shell
 * (`src-tauri/src/browser/files.rs`) saves files into the user's Downloads folder and reports each
 * change as a `browser://download` event. This strip, at the bottom of the panel, shows the
 * downloads of the open chat since the app started: progress, then "Mostra nella cartella" once saved.
 * Downloads started by the agent and by the user in the panel look the same.
 */
import { useEffect, useState } from 'react'
import { Download as DownloadIcon, FolderOpen, X } from 'lucide-react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { useT } from '@/i18n/use-t'
import { downloadPercent, mergeDownload, type BrowserDownload } from './downloads'

/** How many downloads the strip shows: the most recent ones. */
const MAX_SHOWN = 3

/** Live list of the browser's downloads: the ones already known, then every update. */
function useBrowserDownloads(): BrowserDownload[] {
  const [downloads, setDownloads] = useState<BrowserDownload[]>([])
  useEffect(() => {
    let disposed = false
    let unlisten: (() => void) | undefined
    // Subscribe first, then load what happened before the panel opened: an update in between
    // just replaces the loaded entry.
    void listen<BrowserDownload>('browser://download', (e) => {
      setDownloads((list) => mergeDownload(list, e.payload))
    }).then((stop) => {
      if (disposed) stop()
      else unlisten = stop
    })
    void invoke<BrowserDownload[]>('browser_downloads_get')
      .then((known) => {
        if (!disposed) setDownloads((list) => known.reduce((acc, d) => (acc.some((x) => x.id === d.id) ? acc : [...acc, d]), list))
      })
      .catch(() => {})
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])
  return downloads
}

/** The strip; renders nothing until there is a download the user has not dismissed. */
export function BrowserDownloads({ session }: { session: string }) {
  const t = useT()
  const downloads = useBrowserDownloads()
  // Dismissed ids are only hidden here: the files stay in Downloads.
  const [hidden, setHidden] = useState<Set<string>>(() => new Set())
  const shown = downloads.filter((d) => !hidden.has(d.id) && (d.session === null || d.session === session)).slice(0, MAX_SHOWN)
  if (shown.length === 0) return null

  return (
    <ul className="shrink-0 px-1.5 py-1 text-[0.86rem]" aria-label={t('browser.downloads')}>
      {shown.map((d) => {
        const percent = downloadPercent(d)
        return (
          <li key={d.id} className="flex h-9 items-center gap-2.5 pl-2.5 pr-1">
            <DownloadIcon size={15} className="shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 flex-1 truncate font-medium" title={d.path || d.name}>
              {d.name}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {d.state === 'completed'
                ? t('browser.download_done')
                : d.state === 'canceled'
                  ? t('browser.download_canceled')
                  : percent === null
                    ? t('browser.download_running')
                    : t('browser.download_percent', { percent })}
            </span>
            {d.state === 'completed' ? (
              <button
                type="button"
                onClick={() => void invoke('browser_download_reveal', { id: d.id }).catch(() => {})}
                className="focus-ring flex h-7 shrink-0 items-center gap-1.5 rounded-[9px] px-2 font-semibold text-foreground transition-colors hover:bg-foreground/[0.08]"
              >
                <FolderOpen size={14} aria-hidden />
                {t('browser.download_reveal')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setHidden((s) => new Set(s).add(d.id))}
              className="focus-ring flex size-7 shrink-0 items-center justify-center rounded-[9px] text-muted-foreground transition-colors hover:bg-foreground/[0.07] hover:text-foreground"
              title={t('browser.download_hide')}
              aria-label={t('browser.download_hide')}
            >
              <X size={14} aria-hidden />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
