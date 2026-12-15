/**
 * "Models" screen: the models pi can use right now, grouped by provider, with a shortcut to the
 * provider keys screen.
 *
 * Role: first version of the Models section of docs/architettura.md ("Modelli LLM"). It only
 * lists what pi reports (`get_available_models`, i.e. the providers whose key is configured),
 * followed by the local-models section (hardware, recommended catalog, downloads: `LocalModels`);
 * key verification and starting llama-server arrive in later phases. Rendered by `App` at
 * `/models`, inside `DesktopMainShell` so the conversation sidebar stays visible.
 */
import { useEffect, useState } from 'react'
import { Cpu, KeyRound } from 'lucide-react'
import Link from 'next/link'
import { SecondaryPageLayout } from '@/components/layout/SecondaryPageLayout'
import { piClient } from '../backend/pi/client'
import { useDesktopT } from '../i18n/desktop'
import LocalModels from './LocalModels'

/** The parts of pi's model object this screen reads (same shape as in `local/routes.ts`). */
interface PiModel {
  id: string
  provider: string
  name?: string
}

/** Models grouped by provider, keeping the order pi returned them in. */
function groupByProvider(models: PiModel[]): Array<[string, PiModel[]]> {
  const groups = new Map<string, PiModel[]>()
  for (const m of models) groups.set(m.provider, [...(groups.get(m.provider) ?? []), m])
  return [...groups]
}

/** The models page. */
export default function Models() {
  const t = useDesktopT()
  // `null` while loading; an array (possibly empty) once pi answered.
  const [models, setModels] = useState<PiModel[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Ask pi once on mount. Promise chain with a cancel flag so state is not set after unmount.
  useEffect(() => {
    let cancelled = false
    piClient
      .request<{ models: PiModel[] }>({ type: 'get_available_models' })
      .then((r) => {
        if (!cancelled) setModels(r.models ?? [])
      })
      .catch((err) => {
        // pi not running (e.g. UI opened in a plain browser): show the reason, not an empty list.
        if (!cancelled) setError(String(err instanceof Error ? err.message : err))
      })
    return () => {
      cancelled = true
    }
  }, [])

  const keysLink = (
    <Link
      href="/settings/providers"
      className="focus-ring inline-flex items-center gap-1.5 rounded-xl bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
    >
      <KeyRound className="h-4 w-4" aria-hidden />
      {t('desktop.models.manageKeys')}
    </Link>
  )

  return (
    // The shell does not scroll its content: the page owns its scroll area.
    <div className="h-full overflow-y-auto">
      <SecondaryPageLayout
        title={t('desktop.models.title')}
        subtitle={t('desktop.models.intro')}
        headerIcon={<Cpu className="h-5 w-5" aria-hidden />}
        headerAction={keysLink}
        backLabel={t('desktop.models.back')}
      >
        {error ? (
          <p role="alert" className="rounded-lg bg-muted px-3 py-2 text-sm">
            {t('desktop.models.error', { error })}
          </p>
        ) : models === null ? (
          <p className="text-sm text-muted-foreground">{t('desktop.models.loading')}</p>
        ) : models.length === 0 ? (
          <p className="rounded-2xl border border-border bg-card/60 px-4 py-6 text-sm text-muted-foreground">
            {t('desktop.chat.noModel')}
          </p>
        ) : (
          <div className="flex flex-col gap-6">
            {groupByProvider(models).map(([provider, list]) => (
              <section key={provider}>
                <h2 className="mb-2 text-sm font-semibold capitalize">
                  {provider} <span className="font-normal text-muted-foreground">({list.length})</span>
                </h2>
                <ul className="flex flex-col gap-1.5">
                  {list.map((m) => (
                    <li key={m.id} className="rounded-xl border border-border bg-card/60 px-4 py-2.5">
                      <div className="text-sm font-medium">{m.name || m.id}</div>
                      {m.name ? <div className="text-xs text-muted-foreground">{m.id}</div> : null}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}

        {/* Local models: hardware, recommendations and downloads (own loading/error states). */}
        <h2 className="mb-3 mt-8 text-base font-semibold">{t('desktop.models.local.title')}</h2>
        <LocalModels />
      </SecondaryPageLayout>
    </div>
  )
}
