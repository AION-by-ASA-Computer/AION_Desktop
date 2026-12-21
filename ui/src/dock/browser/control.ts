/**
 * Who drives the agent browser, and what the agent is about to act on: state for the Browser
 * panel (BrowserPanel.tsx) and the header pill (shell/BrowserDockButton.tsx).
 *
 * Plan 1.8 / 2.4 (docs/piano-browser-integrato.md); the state lives in the shell
 * (src-tauri/src/browser/control.rs):
 * - `useBrowserControl` follows `browser://control`: `agent` (normal), `handoff` (the agent asked
 *   the user to sign in / solve a CAPTCHA / do something and waits) or `user` (the user pressed
 *   "Prendo io il controllo"; the agent's browser tools wait until control is given back);
 * - `useAgentHighlight` follows `browser://highlight`: the box of the element the agent is about to
 *   click, type into or choose from, kept for a moment so the panel can outline it;
 * - `useBrowserConfirm` follows `browser://confirm`: an action the browser's safety rules hold
 *   until the user allows it (src-tauri/src/browser/mcp.rs).
 *
 * The agent reaches the browser through the `browser` MCP server of the built-in `aion` plugin, so
 * its tools are named `mcp__browser__<tool>` ([`BROWSER_TOOL_PREFIX`]; built-in servers keep their
 * bare name, see `pi_name` in src-tauri/src/plugins/mcp.rs).
 */
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { useEffect, useState } from 'react'

/** Event names, as in control.rs (`CONTROL_EVENT`) and bridge.rs (`HIGHLIGHT_EVENT`). */
export const CONTROL_EVENT = 'browser://control'
export const HIGHLIGHT_EVENT = 'browser://highlight'
/** As in mcp.rs (`CONFIRM_EVENT`). */
export const CONFIRM_EVENT = 'browser://confirm'

/** Name prefix of the agent browser's tools as pi registers them (`plugin_<plugin>_<server>`). */
export const BROWSER_TOOL_PREFIX = 'mcp__browser__'
/** The tool that hands the browser to the user and waits (sign in, CAPTCHA, ...). */
export const HANDOFF_TOOL = `${BROWSER_TOOL_PREFIX}handoff`

/** `ConfirmCard` of mcp.rs: an action waiting for the user's approval. */
export interface BrowserConfirm {
  id: number
  /** What the agent wants to do, already in the user's language. */
  summary: string
}

/** `ControlView` of control.rs. */
export type BrowserControl =
  | { mode: 'agent' }
  | { mode: 'handoff'; reason: string; kind: 'login' | 'captcha' | 'other' }
  | { mode: 'user' }

/** Box of the element the agent acts on, in page CSS pixels of the viewport. */
export interface AgentHighlight {
  x: number
  y: number
  width: number
  height: number
  /** Bridge method: `click`, `type` or `select`. */
  action: string
  /** Element label as the shell describes it, e.g. «Cerca». */
  label: string
}

/** How long an outline stays on screen (the shell waits ~0.35 s before acting, then the page reacts). */
const HIGHLIGHT_MS = 1600

/**
 * Whether the agent browser is on (`browser_enabled_get`): false only when the company's IT
 * turned it off for this computer (src-tauri/src/browser/managed.rs). Assumed on until the shell
 * answers, so nothing flickers on the usual machine.
 */
export function useBrowserEnabled(): boolean {
  const [enabled, setEnabled] = useState(true)
  useEffect(() => {
    let disposed = false
    void invoke<boolean>('browser_enabled_get').then(
      (value) => {
        if (!disposed) setEnabled(value)
      },
      () => {},
    )
    return () => {
      disposed = true
    }
  }, [])
  return enabled
}

/**
 * The current control mode. The first value comes from `browser_control_get` (a panel opened
 * during a handoff must show it at once); changes arrive as events.
 */
export function useBrowserControl(): BrowserControl {
  const [control, setControl] = useState<BrowserControl>({ mode: 'agent' })
  useEffect(() => {
    let disposed = false
    void invoke<BrowserControl>('browser_control_get').then(
      (value) => {
        if (!disposed) setControl(value)
      },
      () => {},
    )
    const unlisten = listen<BrowserControl>(CONTROL_EVENT, ({ payload }) => {
      if (!disposed) setControl(payload)
    })
    return () => {
      disposed = true
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [])
  return control
}

/** "Prendo io il controllo": the agent's browser tools wait until control is given back. */
export function takeControl(): Promise<void> {
  return invoke('browser_control_take')
}

/**
 * Gives control back to the agent: "Restituisci ad AION" / "Ho finito" (`cancelled` false), or
 * "Annulla" on a handoff (the agent is told the user cancelled).
 */
export function releaseControl(cancelled = false): Promise<void> {
  return invoke('browser_control_release', { cancelled })
}

/**
 * The browser action waiting for the user's approval, or null. The first value comes from
 * `browser_confirm_get` (a chat opened while the agent waits must show it); changes arrive as events.
 */
export function useBrowserConfirm(): BrowserConfirm | null {
  const [confirm, setConfirm] = useState<BrowserConfirm | null>(null)
  useEffect(() => {
    let disposed = false
    void invoke<BrowserConfirm | null>('browser_confirm_get').then(
      (value) => {
        if (!disposed) setConfirm(value)
      },
      () => {},
    )
    const unlisten = listen<BrowserConfirm | null>(CONFIRM_EVENT, ({ payload }) => {
      if (!disposed) setConfirm(payload)
    })
    return () => {
      disposed = true
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [])
  return confirm
}

/** The user's answer on the confirmation card; the shell then runs the action or tells the agent no. */
export function answerConfirm(id: number, allow: boolean): Promise<void> {
  return invoke('browser_confirm_answer', { id, allow })
}

/** The element the agent is acting on right now, or null. */
export function useAgentHighlight(): AgentHighlight | null {
  const [highlight, setHighlight] = useState<AgentHighlight | null>(null)
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const unlisten = listen<AgentHighlight>(HIGHLIGHT_EVENT, ({ payload }) => {
      if (disposed) return
      clearTimeout(timer)
      setHighlight(payload)
      timer = setTimeout(() => setHighlight(null), HIGHLIGHT_MS)
    })
    return () => {
      disposed = true
      clearTimeout(timer)
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [])
  return highlight
}
