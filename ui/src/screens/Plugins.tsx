/**
 * "Plugins" screen entry point.
 *
 * Role: thin wrapper so `App` imports `screens/Plugins` like the other screens; the page itself lives in
 * `screens/plugins/PluginsPage.tsx` and is rendered at `/plugins` inside the main shell, so the
 * conversation sidebar stays visible.
 */
import PluginsPage from './plugins/PluginsPage'

export default function Plugins() {
  return <PluginsPage />
}
