/**
 * "Cloud" tab: the models pi can use through provider API keys, grouped by provider.
 *
 * Role: the original content of the Models screen, kept as its own tab. It lists what pi
 * reports (`get_available_models`, i.e. providers whose key is configured) and links to the key
 * management screen. Used by: ModelsPage.
 */
import { useEffect, useState } from 'react'
import { KeyRound } from 'lucide-react'
import Link from 'next/link'
import { piClient } from '../../backend/pi/client'
import { useDesktopT } from '../../i18n/desktop'

interface PiModel { id: string; provider: string; name?: string }

export function CloudTab({ t }: { t: ReturnType<typeof useDesktopT> }) {
  // `null` while loading; an array (possibly empty) once pi answered.
  const [models, setModels] = useState<PiModel[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    piClient
      .request<{ models: PiModel[] }>({ type: 'get_available_models' })
      .then((r) => !cancelled && setModels(r.models ?? []))
      // pi not running (e.g. UI in a plain browser): show the reason, not an empty list.
      .catch((e) => !cancelled && setError(String(e instanceof Error ? e.message : e)))
    return () => { cancelled = true }
  }, [])

  const groups = new Map<string, PiModel[]>()
  for (const m of models ?? []) groups.set(m.provider, [...(groups.get(m.provider) ?? []), m])

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">{t('desktop.models.intro')}</p>
        <Link href="/settings/providers" className="focus-ring inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-sm font-medium text-primary-foreground">
          <KeyRound className="h-4 w-4" aria-hidden />{t('desktop.models.manageKeys')}
        </Link>
      </div>
      {error ? (
        <p role="alert" className="rounded-lg bg-muted px-3 py-2 text-sm">{t('desktop.models.error', { error })}</p>
      ) : models === null ? (
        <p className="text-sm text-muted-foreground">{t('desktop.models.loading')}</p>
      ) : models.length === 0 ? (
        <p className="rounded-2xl border border-dashed border-border px-6 py-8 text-center text-sm text-muted-foreground">{t('desktop.chat.noModel')}</p>
      ) : (
        [...groups].map(([provider, list]) => (
          <section key={provider}>
            <h2 className="mb-2 text-sm font-semibold capitalize">{provider} <span className="font-normal text-muted-foreground">({list.length})</span></h2>
            <ul className="flex flex-col gap-1.5">
              {list.map((m) => (
                <li key={m.id} className="rounded-xl border border-border bg-card/60 px-4 py-2.5">
                  <div className="text-sm font-medium">{m.name || m.id}</div>
                  {m.name ? <div className="text-xs text-muted-foreground">{m.id}</div> : null}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </div>
  )
}
