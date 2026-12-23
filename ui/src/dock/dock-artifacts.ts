/**
 * Derives the artifact rows of the right dock from the chat feed (Phase 5, Traccia A / T4).
 *
 * Role: `DockShell` shows what the agent wrote; the data already lives in the turn timelines —
 * stored messages carry persisted `artifact` timeline segments, the live turn carries the ones
 * still streaming. This pure function flattens both into the vendor `DockArtifactItem` shape the
 * copied `ArtifactsPanel` renders, so no extra state is kept (single source of truth = timelines).
 * The list keeps its identity while no row changes: `ChatView` refills the whole dock, browser
 * panel included, whenever it gets a new one, and it asks again at every update of a running turn.
 * Used by: `dock/DockShell.tsx` (through ChatView's feed).
 */
import type { DockArtifactItem } from '@/dock/ArtifactsPanel'
import type { ChatMessage } from '@/chat/lib/chat-message'
import type { TurnRecord } from '@/chat/turn-store'
import { artifactLanguage } from '@/lib/artifacts'
import type { TurnSegment } from '@/domain/sse/types'

/** One artifact segment rendered into a dock row (`streaming` marks the live, unfinished ones). */
function toItem(seg: TurnSegment, order: number, source: 'history' | 'live', streaming: boolean): DockArtifactItem | null {
  if (seg.kind !== 'artifact') return null
  const language = artifactLanguage(seg.artType, seg.savedPath || '')
  return {
    key: `${source}:${seg.id}`,
    id: seg.id,
    title: seg.title || seg.savedPath?.split('/').pop() || 'artifact',
    language,
    typeLabel: seg.artType,
    savedPath: seg.savedPath,
    execution: seg.execution,
    source,
    order,
    // Live rows keep the buffer so `StreamingContentPreview` can show it; stored rows render
    // collapsed with no buffer (same rule as the timeline's CodeArtifactBlock).
    buffer: streaming ? seg.buffer : seg.savedPath ? '' : seg.buffer,
    streaming,
  }
}

/**
 * Last list returned for a transcript, to hand the same one back when nothing changed. Keyed by the
 * transcript array (stable while a turn streams, see `chat/lib/use-feed.ts`), so chats never mix and
 * an entry disappears with its transcript.
 */
const lastItems = new WeakMap<ChatMessage[], DockArtifactItem[]>()

/** True when both rows show the same thing (every field is a primitive or an object kept as is). */
function sameItem(a: DockArtifactItem, b: DockArtifactItem): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof DockArtifactItem>
  return [...keys].every((k) => Object.is(a[k], b[k]))
}

/**
 * Artifact rows for the dock: stored messages first (oldest first), then the live turn. Artifacts
 * whose type is `plan` are filtered out here — the desktop has no plan tab
 * (docs/piano-fase-5-dock.md "Cosa NON è in scope"). Returns the previous array when the rows of the
 * same transcript are unchanged.
 */
export function dockArtifactItems(messages: ChatMessage[], turn: TurnRecord | undefined): DockArtifactItem[] {
  const items: DockArtifactItem[] = []
  let order = 0
  for (const m of messages) {
    for (const seg of m.segments ?? []) {
      const item = toItem(seg, order++, 'history', false)
      if (item) items.push(item)
    }
  }
  if (turn && turn.status === 'running') {
    for (const seg of turn.state.segments) {
      const item = toItem(seg, order++, 'live', true)
      if (item) items.push(item)
    }
  }
  const next = items.filter((i) => i.typeLabel.toLowerCase() !== 'plan')
  const previous = lastItems.get(messages)
  if (previous?.length === next.length && previous.every((item, i) => sameItem(item, next[i]!))) return previous
  lastItems.set(messages, next)
  return next
}
