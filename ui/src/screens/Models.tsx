/**
 * "Models" screen entry point.
 *
 * Role: thin wrapper so `App` keeps importing `screens/Models`; the screen itself lives in
 * `screens/models/ModelsPage.tsx` (ready list, catalog, cloud providers, resource rail) and is
 * rendered at `/models` inside `DesktopMainShell`, so the conversation sidebar stays visible.
 * See docs/architettura.md, "Modelli LLM" and docs/modelli-locali.md.
 */
import ModelsPage from './models/ModelsPage'

export default function Models() {
  return <ModelsPage />
}
