/**
 * Theme of the UI: the user's choice (light, dark or same as the system) and the theme it results in.
 *
 * Ported from AION_Agents chat-ui (`lib/theme/chat-theme.ts`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * The desktop adds the "system" choice. The choice is what is stored; `data-theme` on `<html>`, which the
 * styles read, is always the resulting `light` or `dark`. The inline script in `index.html` applies the
 * same rule before the first paint: keep the two in step. Used by the profile menu, by Settings →
 * Preferences and by `AppearanceSync`.
 */

import { useSyncExternalStore } from "react";

/** The theme on screen. */
export type ChatTheme = "dark" | "light";
/** What the user chose. */
export type ThemePreference = ChatTheme | "system";

export const CHAT_THEME_STORAGE_KEY = "aion-chat-theme";
const SYSTEM_LIGHT_QUERY = "(prefers-color-scheme: light)";

const listeners = new Set<() => void>();

function notifyThemeListeners(): void {
  listeners.forEach((fn) => fn());
}

export function subscribeChatTheme(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The user's choice; without a stored one, the theme already on the page (dark by default). */
export function readThemePreference(): ThemePreference {
  if (typeof window === "undefined") return "dark";
  try {
    const stored = localStorage.getItem(CHAT_THEME_STORAGE_KEY);
    if (stored === "light" || stored === "dark" || stored === "system") return stored;
  } catch {
    /* ignore */
  }
  return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

/** The theme a choice results in right now. */
function resolveTheme(preference: ThemePreference): ChatTheme {
  if (preference !== "system") return preference;
  return window.matchMedia(SYSTEM_LIGHT_QUERY).matches ? "light" : "dark";
}

/** The theme on screen, with "system" already resolved. */
export function readChatTheme(): ChatTheme {
  return resolveTheme(readThemePreference());
}

/** Applies a choice to the page, remembers it on this device and tells the subscribers. */
export function applyChatTheme(preference: ThemePreference): void {
  document.documentElement.dataset.theme = resolveTheme(preference);
  try {
    localStorage.setItem(CHAT_THEME_STORAGE_KEY, preference);
  } catch {
    /* ignore */
  }
  notifyThemeListeners();
}

/** Follows the system's light/dark changes while the choice is "system". Returns the function that stops. */
export function watchSystemTheme(): () => void {
  const query = window.matchMedia(SYSTEM_LIGHT_QUERY);
  const onChange = () => {
    if (readThemePreference() === "system") applyChatTheme("system");
  };
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Theme on screen and its setter, for controls that only know light and dark (profile menu). */
export function useChatTheme(): [ChatTheme, (theme: ChatTheme) => void] {
  const theme = useSyncExternalStore(subscribeChatTheme, readChatTheme, () => "dark" as ChatTheme);
  return [theme, applyChatTheme];
}

/** The user's choice, "system" included, and its setter (Settings → Preferences). */
export function useThemePreference(): [ThemePreference, (preference: ThemePreference) => void] {
  const preference = useSyncExternalStore(subscribeChatTheme, readThemePreference, () => "dark" as ThemePreference);
  return [preference, applyChatTheme];
}
