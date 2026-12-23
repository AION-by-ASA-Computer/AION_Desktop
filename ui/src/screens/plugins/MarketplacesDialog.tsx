/**
 * Dialog to manage the marketplaces the user follows: see them, stop following one, add one by its GitHub
 * repository.
 *
 * Role: the "Sources" button of the catalog opens it. Adding reads the repository's
 * `.claude-plugin/marketplace.json` first (shell side), so a repository that is not a marketplace is refused
 * with a clear message instead of being saved. Removing a marketplace leaves its installed plugins in place; the
 * official marketplace (`builtin`) cannot be removed, so the catalog is never left empty by mistake.
 * Every change hands the new list back to `PluginsPage` (through `use-market.ts`). Used by: `PluginsPage`.
 */
import { useState } from 'react'
import { Loader2, Store, Trash2 } from 'lucide-react'

import { ModalShell, fieldCls, primaryBtn, secondaryBtn } from '@/components/ui/ModalShell'
import { useData } from '@/data/data-context'
import type { MarketView } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { DEFAULT_MARKETPLACE_ID, marketLabel } from './market-catalog'
import { pluginErrorText } from './plugin-form'

export function MarketplacesDialog({
  markets,
  onChanged,
  onClose,
}: {
  markets: MarketView[]
  /** Called with the full list after an add or a removal. */
  onChanged: (markets: MarketView[]) => void
  onClose: () => void
}) {
  const t = useT()
  const { plugins } = useData()
  const [repo, setRepo] = useState('')
  /** What is running: `add`, or the id of the marketplace being removed. */
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const add = async () => {
    setBusy('add')
    setError(null)
    try {
      const added = await plugins.marketplaceAdd(repo.trim())
      onChanged([...markets, added])
      setRepo('')
    } catch (err) {
      setError(pluginErrorText(err, t))
    } finally {
      setBusy(null)
    }
  }

  const remove = async (id: string) => {
    setBusy(id)
    setError(null)
    try {
      await plugins.marketplaceRemove(id)
      onChanged(markets.filter((m) => m.id !== id))
    } catch (err) {
      setError(pluginErrorText(err, t))
    } finally {
      setBusy(null)
    }
  }

  return (
    <ModalShell
      wide
      icon={<Store className="h-5 w-5" aria-hidden />}
      title={t('desktop.plugins.sourcesTitle')}
      subtitle={t('desktop.plugins.sourcesSubtitle')}
      closeLabel={t('desktop.plugins.close')}
      onClose={() => {
        if (!busy) onClose()
      }}
      footer={
        <button type="button" className={secondaryBtn} onClick={onClose} disabled={busy !== null}>
          {t('desktop.plugins.close')}
        </button>
      }
    >
      <div className="flex flex-col gap-4">
        {markets.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t('desktop.plugins.marketNone')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border">
            {markets.map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-3.5 py-2.5">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[13.5px] font-semibold">{marketLabel(m.id, m.catalog?.name, t)}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {/* The default catalog is described, not identified by its repository (see `marketLabel`). */}
                    {m.id === DEFAULT_MARKETPLACE_ID ? t('desktop.plugins.marketDefaultText') : m.repo}
                    {m.catalog ? ` · ${t(m.catalog.plugins.length === 1 ? 'desktop.plugins.sourcesCount_one' : 'desktop.plugins.sourcesCount_many', { count: m.catalog.plugins.length })}` : ''}
                  </p>
                </div>
                {m.builtin ? (
                  // A built-in marketplace is always followed: a label instead of the remove button.
                  <span className="shrink-0 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">{t('desktop.plugins.sourcesBuiltin')}</span>
                ) : (
                  <button
                    type="button"
                    onClick={() => void remove(m.id)}
                    disabled={busy !== null}
                    aria-label={t('desktop.plugins.sourcesRemove', { name: marketLabel(m.id, m.catalog?.name, t) })}
                    title={t('desktop.plugins.sourcesRemove', { name: marketLabel(m.id, m.catalog?.name, t) })}
                    className="focus-ring inline-flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-[10px] text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy === m.id ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Trash2 className="h-4 w-4" aria-hidden />}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <form
          className="flex flex-col gap-1 text-sm"
          onSubmit={(e) => {
            e.preventDefault()
            if (repo.trim() && busy === null) void add()
          }}
        >
          <label htmlFor="marketplace-repo">{t('desktop.plugins.sourcesAddLabel')}</label>
          <div className="flex gap-2">
            <input id="marketplace-repo" className={`${fieldCls} min-w-0 flex-1`} value={repo} onChange={(e) => setRepo(e.target.value)} placeholder="owner/repo" spellCheck={false} />
            <button type="submit" className={primaryBtn} disabled={busy !== null || !repo.trim()}>
              {busy === 'add' ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : null}
              {t('desktop.plugins.sourcesAdd')}
            </button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">{t('desktop.plugins.sourcesHint')}</p>
        </form>
        {error ? <p className="text-sm text-destructive">{error}</p> : null}
      </div>
    </ModalShell>
  )
}
