/**
 * The sections of the Settings screen, in menu order.
 *
 * Role: single list behind the menu and the page of `SettingsPage`. To add a section, add it here, give it
 * its texts (`desktop.settings.sections.<id>`) and its content in `SettingsPage`.
 */
import { Bell, Cpu, Info, ScanText, SlidersHorizontal, type LucideIcon } from 'lucide-react'

export type SettingsSectionId = 'models' | 'notifications' | 'preferences' | 'ocr' | 'about'

export interface SettingsSection {
  /** Last part of the address (`/settings/<id>`) and of the text keys. */
  id: SettingsSectionId
  icon: LucideIcon
  /** The section works through the Tauri shell: in a plain browser (UI development) a note replaces it. */
  desktopOnly?: boolean
}

export const SETTINGS_SECTIONS: readonly SettingsSection[] = [
  // First because it is the one opened most often: the others are set once.
  { id: 'models', icon: Cpu },
  { id: 'notifications', icon: Bell, desktopOnly: true },
  { id: 'preferences', icon: SlidersHorizontal },
  { id: 'ocr', icon: ScanText },
  { id: 'about', icon: Info, desktopOnly: true },
]

/** Section of a pathname; the first one for `/settings` and for unknown sections. */
export function settingsSectionFromPath(pathname: string): SettingsSection {
  const id = pathname.split('/')[2]
  return SETTINGS_SECTIONS.find((section) => section.id === id) ?? SETTINGS_SECTIONS[0]!
}
