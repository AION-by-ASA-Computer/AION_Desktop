/**
 * The Models screen: ready-to-start local models, the discoverable catalog, cloud providers,
 * on-premise model servers (vLLM on the company network), and a side rail with live resources, engine status and hardware.
 *
 * Role: replaces the first, single-list version of the screen. Layout: a compact header, then a
 * two-column body on wide windows (tabs on the left, resource rail on the right) that stacks
 * on narrow ones. Rendered by `screens/Models.tsx` inside `DesktopMainShell`, so the
 * conversation sidebar stays visible. All data comes from `useModels`.
 */
import { useState } from 'react'
import { ArrowLeft, Cpu } from 'lucide-react'
import { Link } from '@/router'
import { cn } from '@/lib/cn'
import { useT } from '@/i18n/use-t'
import { ApiTab } from './ApiTab'
import { CloudTab } from './CloudTab'
import { EnginesTab } from './EnginesTab'
import { OnPremTab } from './OnPremTab'
import { DiscoverTab } from './DiscoverTab'
import { Rail } from './Rail'
import { ReadyTab } from './ReadyTab'
import { useModels } from './useModels'

type Tab = 'ready' | 'discover' | 'engines' | 'onprem' | 'api' | 'cloud'

export default function ModelsPage() {
  const t = useT()
  const data = useModels()
  const [tab, setTab] = useState<Tab>('ready')

  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: 'ready', label: t('desktop.models.tab.ready'), count: data.ready?.length },
    { id: 'discover', label: t('desktop.models.tab.discover'), count: data.catalog?.length },
    { id: 'engines', label: t('desktop.models.tab.engines') },
    { id: 'onprem', label: t('desktop.models.tab.onprem') },
    { id: 'api', label: t('desktop.models.tab.api') },
    { id: 'cloud', label: t('desktop.models.tab.cloud') },
  ]

  return (
    // The shell does not scroll its content: the page owns its scroll area.
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-7xl px-4 py-6 text-foreground sm:px-6">
        <header className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-primary/20 bg-primary/10 text-primary"><Cpu className="h-5 w-5" aria-hidden /></span>
            <div>
              <h1 className="text-xl font-semibold tracking-tight">{t('desktop.models.title')}</h1>
              <p className="text-sm text-muted-foreground">{t('desktop.models.subtitle')}</p>
            </div>
          </div>
          <Link href="/" className="focus-ring inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium text-muted-foreground hover:bg-muted hover:text-foreground">
            <ArrowLeft className="h-4 w-4" aria-hidden />{t('desktop.models.back')}
          </Link>
        </header>

        {data.error ? <p role="alert" className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{t('desktop.models.error', { error: data.error })}</p> : null}

        <div className="grid grid-cols-1 gap-6 2xl:grid-cols-[minmax(0,1fr)_17rem]">
          <main className="min-w-0">
            <div role="tablist" className="mb-5 flex gap-1 border-b border-border">
              {tabs.map((x) => (
                <button
                  key={x.id}
                  role="tab"
                  type="button"
                  aria-selected={tab === x.id}
                  onClick={() => setTab(x.id)}
                  className={cn('focus-ring -mb-px inline-flex items-center gap-2 rounded-t-md border-b-2 px-4 py-2.5 text-sm font-medium transition', tab === x.id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground')}
                >
                  {x.label}
                  {x.count != null ? <span className="rounded-full bg-muted px-1.5 text-[11px] tabular-nums text-muted-foreground">{x.count}</span> : null}
                </button>
              ))}
            </div>
            {tab === 'ready' ? <ReadyTab data={data} t={t} goDiscover={() => setTab('discover')} goApi={() => setTab('api')} /> : null}
            {tab === 'discover' ? <DiscoverTab data={data} t={t} /> : null}
            {tab === 'engines' ? <EnginesTab data={data} t={t} /> : null}
            {tab === 'onprem' ? <OnPremTab t={t} /> : null}
            {tab === 'api' ? <ApiTab runtime={data.runtime} t={t} /> : null}
            {tab === 'cloud' ? <CloudTab t={t} /> : null}
          </main>
          <Rail hardware={data.hardware} resources={data.resources} engine={data.engine} runtime={data.runtime} onRedetect={data.redetect} goEngines={() => setTab('engines')} t={t} />
        </div>
      </div>
    </div>
  )
}
