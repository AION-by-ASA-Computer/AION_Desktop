/**
 * "Settings" screen entry point.
 *
 * Role: thin wrapper so `App` keeps importing `screens/Settings`; the screen itself lives in
 * `screens/settings/SettingsPage.tsx` and is rendered at `/settings` and `/settings/<section>`
 * inside `MainShell`.
 */
import SettingsPage from './settings/SettingsPage'

export default function Settings() {
  return <SettingsPage />
}
