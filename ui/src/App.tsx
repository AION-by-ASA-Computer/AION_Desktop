/**
 * Root component: picks the screen for the current path.
 *
 * Phase 1 only has the foundations check page; the real routes (`/c/:id`, `/models`,
 * `/settings`, `/debug`) arrive with the shell and chat phases of the rebuild.
 */
import Foundations from '@/screens/Foundations'

export default function App() {
  return <Foundations />
}
