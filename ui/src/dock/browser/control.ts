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
 * - `useBrowserConfirms` follows `browser://confirm`: the actions the browser's safety rules hold
 *   until the user allows them (src-tauri/src/browser/mcp.rs).
 *
 * Every chat has its own state (its *session*, see session.ts), because several agents browse at the
 * same time: the panel looks at its own, BrowserWaitNotice.tsx also points to the others.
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
  /** The chat that asks. */
  session: string
  /** What the agent wants to do, already in the user's language. */
  summary: string
}

/** `ControlView` of control.rs. */
export type BrowserControl =
  | { mode: 'agent' }
  | { mode: 'handoff'; reason: string; kind: 'login' | 'captcha' | 'other' }
  | { mode: 'user' }

/** The agent drives: the state of every chat not listed by the shell. */
const AGENT_DRIVES: BrowserControl = { mode: 'agent' }

/** `SessionControl` of control.rs. */
interface SessionControl {
  session: string
  control: BrowserControl
}

/** Box of the element the agent acts on, in page CSS pixels of the viewport. */
export interface AgentHighlight {
  session: string
  /** The tab the element is in. */
  tab: string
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
 * One value per session, kept in step with the shell: `load` reads what was there before the component
 * mounted (a panel opened during a handoff must show it at once), then `event` brings the changes.
 *
 * @param change the session an event is about and its new value, null = none any more. Must be stable
 */
function useBySession<T, E>(command: string, event: string, load: (item: never) => [string, T], change: (payload: E) => [string, T | null]) {
  const [values, setValues] = useState<ReadonlyMap<string, T>>(new Map())
  useEffect(() => {
    let disposed = false
    // Sessions an event spoke about: newer than what the command answers.
    const heard = new Set<string>()
    const unlisten = listen<E>(event, ({ payload }) => {
      if (disposed) return
      const [session, value] = change(payload)
      heard.add(session)
      setValues((current) => {
        const next = new Map(current)
        if (value === null) next.delete(session)
        else next.set(session, value)
        return next
      })
    })
    void unlisten
      .then(() => invoke<never[]>(command))
      .then((items) => {
        const known = items.map(load).filter(([session]) => !heard.has(session))
        if (!disposed && known.length > 0) setValues((current) => new Map([...known, ...current]))
      })
      .catch(() => {})
    return () => {
      disposed = true
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [command, event, load, change])
  return values
}

const loadControl = (item: SessionControl): [string, BrowserControl] => [item.session, item.control]
const changeControl = (item: SessionControl): [string, BrowserControl | null] => [
  item.session,
  item.control.mode === 'agent' ? null : item.control,
]

/** The chats whose browser the user holds (a handoff or "Prendo io il controllo"), by session. */
export function useBrowserControls(): ReadonlyMap<string, BrowserControl> {
  return useBySession<BrowserControl, SessionControl>('browser_control_get', CONTROL_EVENT, loadControl, changeControl)
}

/** Who drives the browser in one chat. */
export function useBrowserControl(session: string): BrowserControl {
  return useBrowserControls().get(session) ?? AGENT_DRIVES
}

/** "Prendo io il controllo": the browser tools of this chat's agent wait until control is given back. */
export function takeControl(session: string): Promise<void> {
  return invoke('browser_control_take', { conversationId: session })
}

/**
 * Gives control back to the agent of a chat: "Restituisci ad AION" / "Ho finito" (`cancelled` false), or
 * "Annulla" on a handoff (the agent is told the user cancelled).
 */
export function releaseControl(session: string, cancelled = false): Promise<void> {
  return invoke('browser_control_release', { conversationId: session, cancelled })
}

const loadConfirm = (card: BrowserConfirm): [string, BrowserConfirm] => [card.session, card]
const changeConfirm = (event: { session: string; card: BrowserConfirm | null }): [string, BrowserConfirm | null] => [event.session, event.card]

/** The browser actions waiting for the user's approval, by session. */
export function useBrowserConfirms(): ReadonlyMap<string, BrowserConfirm> {
  return useBySession<BrowserConfirm, { session: string; card: BrowserConfirm | null }>('browser_confirm_get', CONFIRM_EVENT, loadConfirm, changeConfirm)
}

/** The user's answer on the confirmation card; the shell then runs the action or tells the agent no. */
export function answerConfirm(id: number, allow: boolean): Promise<void> {
  return invoke('browser_confirm_answer', { id, allow })
}

/** The element the agent of a chat is acting on right now, or null. */
export function useAgentHighlight(session: string): AgentHighlight | null {
  const [highlight, setHighlight] = useState<AgentHighlight | null>(null)
  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const unlisten = listen<AgentHighlight>(HIGHLIGHT_EVENT, ({ payload }) => {
      if (disposed || payload.session !== session) return
      clearTimeout(timer)
      setHighlight(payload)
      timer = setTimeout(() => setHighlight(null), HIGHLIGHT_MS)
    })
    return () => {
      disposed = true
      clearTimeout(timer)
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [session])
  return highlight
}
