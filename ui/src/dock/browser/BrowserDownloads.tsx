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
    <ul className="shrink-0 divide-y divide-border/60 border-t border-border/60 text-[11px]" aria-label={t('browser.downloads')}>
      {shown.map((d) => {
        const percent = downloadPercent(d)
        return (
          <li key={d.id} className="flex items-center gap-2 px-2 py-1">
            <DownloadIcon size={12} className="shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate" title={d.path || d.name}>
              {d.name}
            </span>
            <span className="shrink-0 text-muted-foreground">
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
                className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-primary hover:bg-primary/10"
              >
                <FolderOpen size={12} />
                {t('browser.download_reveal')}
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setHidden((s) => new Set(s).add(d.id))}
              className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-muted/60"
              title={t('browser.download_hide')}
              aria-label={t('browser.download_hide')}
            >
              <X size={12} />
            </button>
          </li>
        )
      })}
    </ul>
  )
}
