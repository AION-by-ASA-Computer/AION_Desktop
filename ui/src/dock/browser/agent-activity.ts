/**
 * What the agent is doing with the browser, for the Browser panel and the header pill.
 *
 * The shell emits `browser://agent` around every browser tool call of the model
 * (src-tauri/src/browser/bridge.rs, `AGENT_EVENT`): `{active: true, action, detail}` when the
 * call starts, `active: false` when it ends. `useAgentBrowserActivity` turns that into the
 * current activity, kept on screen a little after the end so a burst of quick calls (open, read,
 * read) shows as one steady "the agent is browsing" instead of flickering.
 */
import { listen } from '@tauri-apps/api/event'
import { useEffect, useRef, useState } from 'react'

/** Tauri event name, as in bridge.rs. */
export const AGENT_EVENT = 'browser://agent'

/**
 * Payload of the event. `action` is the bridge method: `navigate`, `read`, `snapshot`,
 * `screenshot`, `tabs`, `click`, `type`, `select`, `press`, `scroll`, `wait`, `video` or `dialog`
 * (the last two kinds of look and answer show the generic "looking" label).
 */
export interface AgentActivity {
  active: boolean
  action: string
  /** The address for `navigate`, the key for `press`, empty otherwise. */
  detail: string
}

/** How long the activity stays shown after a call ends. */
const LINGER_MS = 1500

/** i18n key describing an action in the panel banner. */
export function activityLabelKey(action: string): string {
  switch (action) {
    case 'navigate':
      return 'browser.agent_navigate'
    case 'read':
      return 'browser.agent_read'
    case 'click':
    case 'type':
    case 'select':
    case 'press':
    case 'scroll':
    case 'wait':
    case 'video':
      return `browser.agent_${action}`
    default:
      return 'browser.agent_looking'
  }
}

/**
 * Current agent activity on the browser, or null when the agent is not using it.
 *
 * @param onStart optional callback for every call start (the header pill uses it to open the
 *                panel when the agent opens a page)
 */
export function useAgentBrowserActivity(onStart?: (activity: AgentActivity) => void): AgentActivity | null {
  const [activity, setActivity] = useState<AgentActivity | null>(null)
  // The listener is registered once; it calls the latest `onStart` through this ref.
  const onStartRef = useRef(onStart)
  useEffect(() => {
    onStartRef.current = onStart
  })

  useEffect(() => {
    let disposed = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const unlisten = listen<AgentActivity>(AGENT_EVENT, ({ payload }) => {
      if (disposed) return
      clearTimeout(timer)
      if (payload.active) {
        setActivity(payload)
        onStartRef.current?.(payload)
      } else {
        timer = setTimeout(() => setActivity(null), LINGER_MS)
      }
    })
    return () => {
      disposed = true
      clearTimeout(timer)
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [])

  return activity
}
