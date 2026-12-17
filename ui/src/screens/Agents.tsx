/**
 * "Agents" screen entry point.
 *
 * Role: thin wrapper so `App` imports `screens/Agents` like the other screens; the page itself lives in
 * `screens/agents/AgentsPage.tsx` and is rendered at `/profiles` inside `DesktopMainShell`, so the
 * conversation sidebar stays visible. See docs/architettura.md, "Profili (agenti)".
 */
import AgentsPage from './agents/AgentsPage'

export default function Agents() {
  return <AgentsPage />
}
