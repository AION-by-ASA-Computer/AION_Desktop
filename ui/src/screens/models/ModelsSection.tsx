/**
 * "Models" section of Settings: the models that run on this computer, the catalog, the engines, the remote
 * models (OpenAI, Claude, Gemini, OpenAI-compatible servers) and the local API.
 *
 * Role: rendered by `settings/SettingsPage.tsx` at `/settings/models`. The open tab is in the address
 * (`?tab=remote`), so other screens can link to one. All shared data comes from `useModels`, which samples the
 * computer's resources only while this section is on screen.
 */
import { useT } from '@/i18n/use-t'
import { useRouter, useSearchParams } from '@/router'
import { ApiTab } from './ApiTab'
import { DiscoverTab } from './DiscoverTab'
import { EnginesTab } from './EnginesTab'
import { ReadyTab } from './ReadyTab'
import { RemoteTab } from './RemoteTab'
import { Notice, Tabs } from './ui'
import { useModels } from './useModels'

const TABS = ['ready', 'discover', 'engines', 'remote', 'api'] as const
export type ModelsTab = (typeof TABS)[number]

export function ModelsSection() {
  const t = useT()
  const router = useRouter()
  const data = useModels()
  const requested = useSearchParams().get('tab')
  const tab = TABS.find((x) => x === requested) ?? 'ready'
  // Replaced, not pushed: Back leaves the section instead of walking through its tabs.
  const go = (id: ModelsTab) => router.replace(`/settings/models?tab=${id}`)

  return (
    <>
      <Tabs
        className="mb-6"
        label={t('desktop.settings.sections.models.title')}
        value={tab}
        onChange={go}
        tabs={TABS.map((id) => ({ id, label: t(`desktop.models.tab.${id}`), count: id === 'ready' ? data.ready?.length : undefined }))}
      />
      {data.error ? <Notice tone="bad" className="mb-6">{t('desktop.models.error', { error: data.error })}</Notice> : null}
      <div role="tabpanel" className="[&>section:first-child]:mt-0" aria-label={t(`desktop.models.tab.${tab}`)}>
        {tab === 'ready' ? <ReadyTab data={data} t={t} go={go} /> : null}
        {tab === 'discover' ? <DiscoverTab data={data} t={t} /> : null}
        {tab === 'engines' ? <EnginesTab data={data} t={t} /> : null}
        {tab === 'remote' ? <RemoteTab t={t} /> : null}
        {tab === 'api' ? <ApiTab runtime={data.runtime} t={t} /> : null}
      </div>
    </>
  )
}
