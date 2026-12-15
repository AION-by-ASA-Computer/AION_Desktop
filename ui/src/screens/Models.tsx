/**
 * "Models" screen: the models pi can use right now, grouped by provider, with a shortcut to the
 * provider keys screen.
 *
 * Role: first version of the Models section of docs/architettura.md ("Modelli LLM"). It only
 * lists what the `models` port reports (pi's `get_available_models`, i.e. the providers whose key
 * is configured); key verification, local models and downloads arrive in later phases. Rendered by
 * `App` at `/models`, inside `MainShell` so the conversation sidebar stays visible.
 */
import { useEffect, useState } from 'react'
import { Cpu, KeyRound } from 'lucide-react'
import { SecondaryPageLayout } from '@/components/layout/SecondaryPageLayout'
import { useData } from '@/data/data-context'
import type { ModelOption } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { Link } from '@/router'

/** Models grouped by provider (the port puts the provider in `description`), in the order received. */
function groupByProvider(models: ModelOption[]): Array<[string, ModelOption[]]> {
  const groups = new Map<string, ModelOption[]>()
  for (const m of models) groups.set(m.description, [...(groups.get(m.description) ?? []), m])
  return [...groups]
}

/** The models page. */
export default function Models() {
  const t = useT()
  const { models: modelsPort } = useData()
  // `null` while loading; an array (possibly empty) once pi answered.
  const [models, setModels] = useState<ModelOption[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Ask the runtime once on mount. Promise chain with a cancel flag so state is not set after unmount.
  useEffect(() => {
    let cancelled = false
    modelsPort
      .list()
      .then((list) => {
        if (!cancelled) setModels(list)
      })
      .catch((err) => {
        // pi not running (e.g. UI opened in a plain browser): show the reason, not an empty list.
        if (!cancelled) setError(String(err instanceof Error ? err.message : err))
      })
    return () => {
      cancelled = true
    }
  }, [modelsPort])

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
                    <li key={m.slug} className="rounded-xl border border-border bg-card/60 px-4 py-2.5">
                      <div className="text-sm font-medium">{m.display_name}</div>
                      <div className="text-xs text-muted-foreground">{m.slug}</div>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
      </SecondaryPageLayout>
    </div>
  )
}
