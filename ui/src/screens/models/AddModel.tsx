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
import { FileInput, Loader2, PackagePlus } from 'lucide-react'

import { Checkbox } from '@/components/ui/Checkbox'
import { cn } from '@/lib/cn'
import { errorCode, formatBytes, formatCount, modelsApi, type HfHit, type HfRepo } from '../../backend/models/api'
import { Badge, Btn, Dialog, Notice, SearchField, Tabs, type T } from './ui'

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

  /** Ticks or unticks a file of the repository. */
  const toggleFile = (path: string, on: boolean) => {
    const next = new Set(picked)
    if (on) next.add(path)
    else next.delete(path)
    setPicked(next)
  }
  const spinner = busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null

  return (
    <Dialog
      icon={<PackagePlus className="h-5 w-5" aria-hidden />}
      title={t('desktop.models.add.title')}
      closeLabel={t('desktop.models.add.close')}
      onClose={onClose}
      footer={
        tab === 'hf' && repo ? (
          <>
            <Btn variant="ghost" onClick={() => setRepo(null)}>{t('desktop.models.add.back')}</Btn>
            <Btn variant="primary" disabled={busy || picked.size === 0} onClick={add}>{t('desktop.models.add.confirm')}</Btn>
          </>
        ) : (
          <Btn variant="ghost" onClick={onClose}>{t('desktop.models.add.close')}</Btn>
        )
      }
    >
      <Tabs label={t('desktop.models.add.title')} value={tab} onChange={setTab} tabs={(['hf', 'local'] as const).map((id) => ({ id, label: t(`desktop.models.add.tab_${id}`) }))} />

      {tab === 'local' ? (
        <div className="mt-5 flex flex-col items-start gap-4">
          <p className="text-sm leading-relaxed text-muted-foreground">{t('desktop.models.add.localHelp')}</p>
          <Btn variant="primary" onClick={importLocal} disabled={busy}>{spinner ?? <FileInput className="h-4 w-4" aria-hidden />}{t('desktop.models.add.pick')}</Btn>
        </div>
      ) : (
        <div className="mt-5 flex flex-col gap-4">
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); search() }}>
            <SearchField value={query} onChange={setQuery} label={t('desktop.models.add.placeholder')} />
            <Btn type="submit" disabled={busy || !query.trim()}>{spinner}{t('desktop.models.add.search')}</Btn>
          </form>

          {!repo && hits ? (
            hits.length === 0 ? <p className="text-sm text-muted-foreground">{t('desktop.models.noResults')}</p> : (
              <ul className="st-panel overflow-hidden">
                {hits.map((h) => (
                  <li key={h.id}>
                    <button type="button" onClick={() => open(h.id)} className="flex w-full items-center justify-between gap-4 px-4 py-3 text-left text-sm outline-none transition-colors hover:bg-foreground/[0.06] focus-visible:bg-foreground/[0.1]">
                      <span className="truncate font-medium">{h.id}</span>
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t('desktop.models.hf.downloads', { n: formatCount(h.downloads) })}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )
          ) : null}

          {repo ? (
            <>
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <strong className="[overflow-wrap:anywhere]">{repo.repo}</strong>
                <Badge>{repo.license}</Badge>
                {repo.gated ? <Badge tone="warn">{t('desktop.models.add.gated')}</Badge> : null}
              </p>
              <ul className="st-panel">
                {repo.files.map((f) => (
                  <li key={f.path} className={cn('flex items-center justify-between gap-4 px-4 py-3', f.sharded && 'opacity-60')}>
                    <Checkbox className="min-w-0 [overflow-wrap:anywhere]" disabled={f.sharded} checked={picked.has(f.path)} onChange={(on) => toggleFile(f.path, on)} label={f.path} />
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{f.sharded ? `${t('desktop.models.add.sharded')} · ` : ''}{formatBytes(f.size_bytes)}</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      )}
      {err ? <Notice tone="bad" className="mt-4">{err}</Notice> : null}
    </Dialog>
  )
}
