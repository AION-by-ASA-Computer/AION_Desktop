/**
 * Root component of the AION Desktop UI.
 *
 * Phase 0: shows only the pi debug page, which verifies the shell <-> pi link. The chat
 * built from chat-ui components (vendor/aion-agent/chat-ui) will replace it as the main view.
 */
import PiDebug from './screens/PiDebug'

/** Renders the current main view. */
export default function App() {
  return <PiDebug />
}
