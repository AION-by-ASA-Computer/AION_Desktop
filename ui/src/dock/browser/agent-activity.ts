/**
 * What the agent is doing with the browser, for the Browser panel and the header pill.
 *
 * The shell emits `browser://agent` around every browser tool call of the model and when a chat is
 * stopped (src-tauri/src/browser/bridge.rs, `AGENT_EVENT`). Several chats can answer at the same time,
 * each on its own pi, so every event names its `caller` and each one is followed by itself:
 * - a call that ends stays on screen a little longer, so a burst of quick calls (open, read, read)
 *   shows as one steady "the agent is browsing" instead of flickering;
 * - between two calls the agent still counts as driving until the turn of that same caller ends;
 * - a stopped chat lets go of the browser at once, and never hides what another chat is doing.
 */
import { listen } from '@tauri-apps/api/event'
import { useEffect, useReducer, useRef } from 'react'

import { useStreamingLanes } from '@/lib/stream-activity'

/** Tauri event name, as in bridge.rs. */
export const AGENT_EVENT = 'browser://agent'

/**
 * Payload of the event. `action` is the bridge method: `navigate`, `read`, `snapshot`,
 * `screenshot`, `tabs`, `click`, `type`, `select`, `press`, `scroll`, `wait`, `video` or `dialog`
 * (the last two kinds of look and answer show the generic "looking" label).
 */
export interface AgentActivity {
  /** The pi that acts: a lane (`main`, `side-1`, ...) or `automation`, as `Caller::id` in lane.rs. */
  caller: string
  /** True from the start of the call to its end. */
  active: boolean
  /** The chat was stopped: the agent will not go on. Only in events with `active: false`. */
  stopped: boolean
  /** Empty when the event only reports a stop. */
  action: string
  /** The address for `navigate`, the key for `press`, empty otherwise. */
  detail: string
}

/** What the events add up to. Changed only by {@link agentReducer}. */
export interface AgentState {
  /** Call shown now: running (`active`), or ended and still lingering; null = none. */
  activity: AgentActivity | null
  /** Callers that used the browser during their running turn. */
  engaged: ReadonlySet<string>
}

/** Inputs of {@link agentReducer}. */
export type AgentUpdate =
  | { type: 'event'; event: AgentActivity }
  /** The lingering of an ended call is over. */
  | { type: 'expire' }
  /** The lanes with a running turn changed. */
  | { type: 'lanes'; lanes: ReadonlySet<string> }

export const IDLE_AGENT: AgentState = { activity: null, engaged: new Set() }

/** How long the activity stays shown after a call ends. */
const LINGER_MS = 1500

/** Next state after an event of the shell, the end of the lingering or a turn that ended. Pure. */
export function agentReducer(state: AgentState, update: AgentUpdate): AgentState {
  switch (update.type) {
    case 'event': {
      const { event } = update
      if (event.active) return { activity: event, engaged: new Set(state.engaged).add(event.caller) }
      // The end of one chat's call or its stop says nothing about the call of another chat.
      const own = state.activity?.caller === event.caller
      if (event.stopped) {
        return {
          activity: own ? null : state.activity,
          engaged: new Set([...state.engaged].filter((caller) => caller !== event.caller)),
        }
      }
      return own ? { ...state, activity: event } : state
    }
    case 'expire':
      // A call that started meanwhile stays.
      return state.activity?.active ? state : { ...state, activity: null }
    case 'lanes':
      return { ...state, engaged: new Set([...state.engaged].filter((caller) => update.lanes.has(caller))) }
  }
}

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
 * Follows the agent's use of the browser.
 *
 * @param onStart optional callback for every call start (the header pill uses it to open the
 *                panel when the agent opens a page)
 * @returns `activity`: the call to describe, or null when there is none; `driving`: the agent holds
 *          the browser, also between two calls of the same turn. An automation has no lane whose turn
 *          could be followed, so it counts as driving only during its calls.
 */
export function useAgentBrowserActivity(onStart?: (activity: AgentActivity) => void): {
  activity: AgentActivity | null
  driving: boolean
} {
  const [state, update] = useReducer(agentReducer, IDLE_AGENT)
  const { activity, engaged } = state
  const lanes = useStreamingLanes()
  // The listener is registered once; it calls the latest `onStart` through this ref.
  const onStartRef = useRef(onStart)
  useEffect(() => {
    onStartRef.current = onStart
  })

  useEffect(() => {
    let disposed = false
    const unlisten = listen<AgentActivity>(AGENT_EVENT, ({ payload }) => {
      if (disposed) return
      update({ type: 'event', event: payload })
      if (payload.active) onStartRef.current?.(payload)
    })
    return () => {
      disposed = true
      void unlisten.then((stop) => stop()).catch(() => {})
    }
  }, [])

  // An ended call lingers; a new call replaces `activity` and so cancels the timer.
  useEffect(() => {
    if (!activity || activity.active) return
    const timer = setTimeout(() => update({ type: 'expire' }), LINGER_MS)
    return () => clearTimeout(timer)
  }, [activity])

  // Forget a caller when its turn ends, or its next turn would count as driving before it uses the
  // browser (state adjusted during render, React's documented pattern).
  if ([...engaged].some((caller) => !lanes.has(caller))) update({ type: 'lanes', lanes })

  return { activity, driving: activity !== null || [...engaged].some((caller) => lanes.has(caller)) }
}
