/**
 * Font of the UI, chosen by the user in Settings → Preferences.
 *
 * Role: localStorage-backed store, like the theme and the text size next to it. The choice is written as
 * `data-ui-font` on `<html>`; the font stacks are in `styles/desktop.css`. Only fonts that are bundled
 * (Inter) or part of the operating system are offered, so nothing is downloaded. The inline script in
 * `index.html` sets the attribute before the first paint: keep its list in step with {@link UI_FONTS}.
 */
import { useSyncExternalStore } from 'react'

export const UI_FONTS = ['inter', 'system', 'serif'] as const
export type UiFont = (typeof UI_FONTS)[number]

export const UI_FONT_STORAGE_KEY = 'aion-ui-font'
const DEFAULT_FONT: UiFont = 'inter'

const listeners = new Set<() => void>()

/** The chosen font. Read from the page, which stays right even when the storage is not available. */
export function readUiFont(): UiFont {
  return UI_FONTS.find((font) => font === document.documentElement.dataset.uiFont) ?? DEFAULT_FONT
}

/** Applies a font to the whole UI and remembers it on this device. */
export function applyUiFont(font: UiFont): void {
  document.documentElement.dataset.uiFont = font
  try {
    localStorage.setItem(UI_FONT_STORAGE_KEY, font)
  } catch {
    // Not stored: the choice still holds until the app closes.
  }
  listeners.forEach((listener) => listener())
}

/** React binding: the chosen font and its setter. */
export function useUiFont(): [UiFont, (font: UiFont) => void] {
  const font = useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }, readUiFont)
  return [font, applyUiFont]
}
