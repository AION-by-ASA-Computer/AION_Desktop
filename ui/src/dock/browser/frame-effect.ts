/**
 * How much the frame around the browser moves while the agent works: a preference of this computer.
 *
 * Role: the animation (`AgentFrame.tsx`) is drawn for as long as the agent drives the browser, which a slow computer
 * may feel. The choice depends on the machine and not on the account, so it lives in localStorage. It is made on the
 * page of the AION plugin (`screens/plugins/BrowserEffect.tsx`) and applies at once, even to a running animation.
 */
import { useSyncExternalStore } from 'react'

/** `full`: two lights and many sparks; `light`: one slow light and a few sparks; `off`: only the still border. */
export const FRAME_EFFECTS = ['full', 'light', 'off'] as const
export type FrameEffect = (typeof FRAME_EFFECTS)[number]

export const FRAME_EFFECT_KEY = 'aion-browser-frame-effect'

const listeners = new Set<() => void>()
/** The choice when localStorage cannot be written: it then lasts until the app closes. */
let unsaved: FrameEffect | null = null

/** The current choice; `full` when none was made or the stored one is not known. */
export function readFrameEffect(): FrameEffect {
  if (unsaved) return unsaved
  try {
    const stored = localStorage.getItem(FRAME_EFFECT_KEY)
    return FRAME_EFFECTS.find((e) => e === stored) ?? 'full'
  } catch {
    return 'full'
  }
}

/** Stores the choice and tells whoever shows it. */
export function setFrameEffect(effect: FrameEffect): void {
  try {
    localStorage.setItem(FRAME_EFFECT_KEY, effect)
    unsaved = null
  } catch {
    unsaved = effect
  }
  listeners.forEach((fn) => fn())
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** The choice, kept up to date. */
export const useFrameEffect = (): FrameEffect => useSyncExternalStore(subscribe, readFrameEffect)
