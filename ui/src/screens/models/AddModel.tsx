/**
 * "Add a model" dialog: search Hugging Face or import a local GGUF file.
 *
 * Role: extends the curated catalog with the user's own choices. From Hugging Face the user
 * searches (or types `owner/name`), picks the quantizations to offer, and the shell registers
 * them as a custom model (its KV geometry is read from the GGUF header). From disk the user
 * picks a `.gguf` file, which is used in place. Gated repositories are reported, not bypassed.
 * Used by: DiscoverTab.
 */
import { useState } from 'react'
import { Loader2, Search, X } from 'lucide-react'
import { errorCode, formatBytes, modelsApi, type HfHit, type HfRepo } from '../../backend/models/api'
import { useDesktopT } from '../../i18n/desktop'
import { Badge, Btn } from './ui'

type T = ReturnType<typeof useDesktopT>

export function AddModel({ t, onClose, onAdded }: { t: T; onClose: () => void; onAdded: () => void }) {
  const [tab, setTab] = useState<'hf' | 'local'>('hf')
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<HfHit[] | null>(null)
  const [repo, setRepo] = useState<HfRepo | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  /** Runs an async step with the busy flag and a shared error line. */
  const run = (fn: () => Promise<void>) => {
    setBusy(true)
    setErr(null)
    fn().catch((e) => setErr(errorCode(e).text)).finally(() => setBusy(false))
  }

  const search = () =>
    run(async () => {
      const q = query.trim()
      if (!q) return
      setRepo(null)
      // `owner/name` goes straight to the file list; anything else is a search.
      if (/^[\w.-]+\/[\w.-]+$/.test(q)) {
        const r = await modelsApi.hfInspect(q)
        setRepo(r)
        setPicked(new Set(r.files.filter((f) => !f.sharded).slice(0, 1).map((f) => f.path)))
      } else {
        setHits(await modelsApi.hfSearch(q))
      }
    })

  const open = (id: string) =>
    run(async () => {
      const r = await modelsApi.hfInspect(id)
      setRepo(r)
      // Preselect the middle-sized file: a sensible default for most computers.
      const usable = r.files.filter((f) => !f.sharded)
      setPicked(new Set(usable.length ? [usable[Math.floor((usable.length - 1) / 2)].path] : []))
    })

  const add = () =>
    run(async () => {
      if (!repo) return
      await modelsApi.customAddHf(repo.repo, [...picked])
      onAdded()
    })

  const importLocal = () =>
    run(async () => {
      const path = await modelsApi.pickGguf()
      if (!path) return
      await modelsApi.customImportLocal(path)
      onAdded()
    })

  return (
    <div role="dialog" aria-modal="true" aria-label={t('desktop.models.add.title')} className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="flex max-h-[85vh] w-full max-w-xl flex-col rounded-2xl border border-border bg-background shadow-xl">
        <header className="flex items-center justify-between border-b border-border px-5 py-3">
          <h3 className="text-base font-semibold">{t('desktop.models.add.title')}</h3>
          <Btn variant="ghost" size="sm" onClick={onClose} aria-label={t('desktop.models.add.close')}><X className="h-4 w-4" aria-hidden /></Btn>
        </header>
        <div className="flex gap-1 border-b border-border px-5 pt-2" role="tablist">
          {(['hf', 'local'] as const).map((id) => (
            <button key={id} role="tab" aria-selected={tab === id} type="button" onClick={() => setTab(id)}
              className={`focus-ring -mb-px rounded-t-md border-b-2 px-3 py-2 text-sm font-medium ${tab === id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
              {t(`desktop.models.add.tab_${id}`)}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {tab === 'local' ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-sm text-muted-foreground">{t('desktop.models.add.localHelp')}</p>
              <Btn variant="primary" onClick={importLocal} disabled={busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}{t('desktop.models.add.pick')}</Btn>
            </div>
          ) : (
            <div className="flex flex-col gap-3">
              <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search() }}>
                <div className="relative flex-1">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
                  <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('desktop.models.add.placeholder')} aria-label={t('desktop.models.add.placeholder')} className="focus-ring h-9 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-sm" />
                </div>
                <Btn variant="primary" type="submit" disabled={busy || !query.trim()}>{busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}{t('desktop.models.add.search')}</Btn>
              </form>

              {!repo && hits ? (
                hits.length === 0 ? <p className="text-sm text-muted-foreground">{t('desktop.models.noResults')}</p> : (
                  <ul className="flex flex-col divide-y divide-border/60 rounded-xl border border-border">
                    {hits.map((h) => (
                      <li key={h.id}>
                        <button type="button" onClick={() => open(h.id)} className="focus-ring flex w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm hover:bg-muted/60">
                          <span className="truncate font-medium">{h.id}</span>
                          <span className="shrink-0 text-xs text-muted-foreground tabular-nums">↓ {h.downloads.toLocaleString()}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}

              {repo ? (
                <div className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-sm">
                    <strong className="truncate">{repo.repo}</strong>
                    <Badge>{repo.license}</Badge>
                    {repo.gated ? <Badge tone="warn">{t('desktop.models.add.gated')}</Badge> : null}
                  </div>
                  <ul className="flex flex-col divide-y divide-border/60 rounded-xl border border-border">
                    {repo.files.map((f) => (
                      <li key={f.path}>
                        <label className={`flex items-center gap-3 px-3 py-2 text-sm ${f.sharded ? 'opacity-50' : 'cursor-pointer hover:bg-muted/60'}`}>
                          <input type="checkbox" disabled={f.sharded} checked={picked.has(f.path)} onChange={(e) => {
                            const next = new Set(picked)
                            if (e.target.checked) next.add(f.path); else next.delete(f.path)
                            setPicked(next)
                          }} />
                          <span className="min-w-0 flex-1 truncate">{f.path}</span>
                          <Badge>{f.quant}</Badge>
                          <span className="w-16 shrink-0 text-right text-xs text-muted-foreground tabular-nums">{formatBytes(f.size_bytes)}</span>
                          {f.sharded ? <Badge tone="warn">{t('desktop.models.add.sharded')}</Badge> : null}
                        </label>
                      </li>
                    ))}
                  </ul>
                  <div className="flex justify-end gap-2">
                    <Btn variant="ghost" onClick={() => setRepo(null)}>{t('desktop.models.add.back')}</Btn>
                    <Btn variant="primary" disabled={busy || picked.size === 0} onClick={add}>{t('desktop.models.add.confirm')}</Btn>
                  </div>
                </div>
              ) : null}
            </div>
          )}
          {err ? <p role="alert" className="mt-3 text-sm text-destructive">{err}</p> : null}
        </div>
      </div>
    </div>
  )
}
