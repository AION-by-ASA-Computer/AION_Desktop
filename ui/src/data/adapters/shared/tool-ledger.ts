/**
 * Tool ledger derived from a stored transcript (shared by every `files` adapter).
 *
 * Role: pi only ever reports the path of a file it reads/writes inside the tool call, so "what the
 * agent touched" is reconstructed from the persisted assistant messages (timeline tool segments,
 * or the legacy `steps` column of old rows). The memory adapter and the shell (disk) adapter both
 * expose `FilesPort.toolLedger` through this single function, so the rule lives in one place.
 */
import type { ChatHistoryMessage, ToolLedgerEntry } from '@/domain/entities'
import type { TurnSegment } from '@/domain/sse/types'

/** Parse a persisted tool segment's `input` (object on timelines, JSON string on legacy steps). */
function asInputObject(input: unknown): Record<string, unknown> | null {
  if (!input) return null
  if (typeof input === 'object') return input as Record<string, unknown>
  if (typeof input === 'string') {
    try {
      return JSON.parse(input) as Record<string, unknown>
    } catch {
      return null
    }
  }
  return null
}

/** Tool calls of a stored assistant message: timeline first, then the legacy `steps` column. */
function toolSegments(m: ChatHistoryMessage): { tool: string; input: Record<string, unknown> | null; ok: boolean; output?: string }[] {
  const out: { tool: string; input: Record<string, unknown> | null; ok: boolean; output?: string }[] = []
  for (const seg of (m.timeline ?? []) as TurnSegment[]) {
    if (seg.kind === 'tool') {
      out.push({ tool: seg.name, input: asInputObject(seg.input), ok: seg.status !== 'error' && !seg.isError, output: seg.output })
    }
  }
  // Old rows stored a JSON `steps` column instead of a timeline; keep them listed.
  for (const step of m.steps ?? []) {
    out.push({ tool: step.name, input: asInputObject(step.input), ok: !step.is_error, output: step.output })
  }
  return out
}

/**
 * Flatten the tool segments of every stored assistant message, oldest first (the history is in
 * sequence order). `chars`/`dur_ms` were not persisted for every tool: omitted when unknown.
 */
export function buildToolLedger(history: ChatHistoryMessage[]): ToolLedgerEntry[] {
  const entries: ToolLedgerEntry[] = []
  let seq = 0
  for (const m of history) {
    if (m.role !== 'assistant') continue
    for (const t of toolSegments(m)) {
      const rawPath = t.input && typeof t.input.path === 'string' ? t.input.path : null
      entries.push({
        seq: seq++,
        tool: t.tool,
        path: rawPath,
        target: rawPath ?? undefined,
        ok: t.ok,
        chars: t.output?.length,
      })
    }
  }
  return entries
}
