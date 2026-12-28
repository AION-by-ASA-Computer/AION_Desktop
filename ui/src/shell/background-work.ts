/**
 * Keeps the shell informed of what it needs to go on in the background: how many turns are running,
 * and its texts in the language of the UI.
 *
 * Role: when the window is closed the shell (`src-tauri/src/lifecycle.rs`) hides it instead of
 * quitting if a turn is running. Only the UI knows the whole length of a turn, from the click on Send
 * to the saved answer: pi reports just the part in the middle. The texts are those of the tray menu,
 * of the "goes on in the background" notification, of the quit confirmation and of the automations'
 * notifications.
 * Started once by `MainShell` through {@link useBackgroundWork}.
 */
import { invoke, isTauri } from '@tauri-apps/api/core'
import { useEffect } from 'react'

import { runningConversationIds, subscribeTurns } from '@/chat/turn-store'
import { subscribe as subscribeLocale, t } from '@/i18n/i18n-store'

/** Texts of the shell: the fields of `ShellTexts` in lifecycle.rs, and the keys under `desktop.shell`. */
const TEXT_KEYS = ['open', 'quit', 'background', 'quitTitle', 'quitBody', 'quitConfirm', 'quitCancel'] as const

/** Texts of the automations' notifications: `AutomationTexts` in lifecycle.rs, `desktop.shell.automation` here. */
const AUTOMATION_KEYS = [
  'startedTitle', 'startedBody', 'doneTitle', 'doneBody', 'failedTitle', 'failedBody',
  'confirmTitle', 'confirmBody', 'skippedTitle', 'stillRunning', 'unavailable', 'openChat',
] as const

/** Current translations of `keys`. `{{name}}` is left as it is: the shell fills it in. */
const translated = (prefix: string, keys: readonly string[]) => Object.fromEntries(keys.map((key) => [key, t(`${prefix}.${key}`)]))

/** Starts reporting; returns the function that stops. Does nothing outside the desktop app. */
export function startBackgroundWork(): () => void {
  if (!isTauri()) return () => {}
  let reported: number | null = null
  const reportTurns = () => {
    const count = runningConversationIds().length
    // The store also notifies every streamed chunk: only a new number is worth a call.
    if (count === reported) return
    reported = count
    void invoke('turns_running', { count }).catch((err: unknown) => console.warn('[background-work]', err))
  }
  const sendTexts = () => {
    const texts = { ...translated('desktop.shell', TEXT_KEYS), automation: translated('desktop.shell.automation', AUTOMATION_KEYS) }
    void invoke('shell_texts_set', { texts }).catch((err: unknown) => console.warn('[background-work]', err))
  }
  // Also at start: after a reload of the page the shell may remember turns that are gone.
  reportTurns()
  sendTexts()
  const stops = [subscribeTurns(reportTurns), subscribeLocale(sendTexts)]
  return () => stops.forEach((stop) => stop())
}

/** Runs the reports for the life of the component; mounted once, in `MainShell`. */
export function useBackgroundWork(): void {
  useEffect(() => startBackgroundWork(), [])
}
