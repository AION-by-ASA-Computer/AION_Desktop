/**
 * In-memory `files` port adapter (Phase 5, docs/piano-fase-5-dock.md T2).
 *
 * Role: implementation of `FilesPort` with NO real storage: uploaded bytes live in a Map for the
 * app session (the same lifetime as the memory conversation store), and the listings for
 * `uploads/` and `workspace/` are DERIVED from the persisted conversation store — attachments from
 * the stored user messages, workspace files from the write-tool segments of the stored timelines
 * (a file written by pi only ever has its path in the tool input, docs/ui-dock-feasibility.md).
 * Phase 6 replaces this with the Tauri/Rust adapter reading `files/<conversation>/` — composition
 * root change only (docs/piano-fase-6-storage.md).
 *
 * Why bytes only for uploads: pi writes workspace files to disk inside its own session and never
 * hands the bytes to the WebView; until the storage folder exists, workspace rows are listed but
 * not downloadable/previewable (downloadUrl/readBytes return null — the UI disables those actions).
 *
 * Used by: the composition root (`data/index.ts`), through `AppData.files`.
 */
import type { AttachmentRef, ChatHistoryMessage, SessionFileRow, ToolLedgerEntry } from '@/domain/entities'
import type { TurnSegment } from '@/domain/sse/types'
import type { ConversationsPort } from '@/data/conversations'
import type { FilesPort } from '@/data/files'

/** One stored upload: the reference plus the bytes kept for this app session. */
interface StoredUpload {
  ref: AttachmentRef
  bytes: Uint8Array
}

/** Write-family tools whose `path` input means "this file now exists in the workspace". */
const WRITE_TOOLS = new Set(['write', 'edit', 'multiedit'])

/** Dependencies of {@link createMemoryFiles}. */
export interface MemoryFilesDeps {
  /** Read side of the conversation store: listings derive from the persisted messages. */
  conversations: Pick<ConversationsPort, 'history'>
}

/** The memory `files` adapter; extra methods are for the pi chat adapter and tests. */
export interface MemoryFilesAdapter extends FilesPort {
  /**
   * Keep the bytes of a composer upload so the dock can list and preview it (the chat adapter
   * calls this when a turn starts, mirroring the `AttachmentRef` it persists on the user message).
   */
  recordUpload(conversationId: string, ref: AttachmentRef, bytes: Uint8Array): void
  /** Forget everything (test isolation). */
  reset(): void
}

/** Normalise a subdir argument to `name/` (or '' for the root). */
function normalizeSubdir(subdir: string): string {
  const s = subdir.replace(/^\/+|\/+$/g, '')
  return s ? `${s}/` : ''
}

/** Basename of a workspace-relative path (display name fallback). */
function basename(relativePath: string): string {
  return relativePath.split('/').filter(Boolean).pop() ?? relativePath
}

/**
 * Guess a mime type from the extension. The ledger carries no mime; the preview only branches on
 * pdf-vs-text anyway, so a small table is enough (unknown → application/octet-stream).
 */
function mimeFromPath(p: string): string {
  const ext = p.split('.').pop()?.toLowerCase() ?? ''
  const table: Record<string, string> = {
    md: 'text/markdown',
    markdown: 'text/markdown',
    txt: 'text/plain',
    text: 'text/plain',
    csv: 'text/csv',
    json: 'application/json',
    html: 'text/html',
    htm: 'text/html',
    css: 'text/css',
    js: 'text/javascript',
    ts: 'text/plain',
    tsx: 'text/plain',
    jsx: 'text/plain',
    py: 'text/plain',
    rs: 'text/plain',
    pdf: 'application/pdf',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
  }
  return table[ext] ?? 'application/octet-stream'
}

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

/** Create the memory files adapter. One instance per app (per `createAppData()` call). */
export function createMemoryFiles(deps: MemoryFilesDeps): MemoryFilesAdapter {
  /** conversationId -> relative_path -> upload. Uploads mirror the persisted attachment refs. */
  const uploads = new Map<string, Map<string, StoredUpload>>()
  /** conversationId -> relative_path -> cached object URL (revoked when the entry is replaced). */
  const urlCache = new Map<string, Map<string, string>>()

  function uploadsOf(conversationId: string): Map<string, StoredUpload> {
    let m = uploads.get(conversationId)
    if (!m) {
      m = new Map()
      uploads.set(conversationId, m)
    }
    return m
  }

  /** Attachment refs persisted on the user messages of the conversation, oldest first. */
  async function storedAttachments(conversationId: string): Promise<AttachmentRef[]> {
    const history = await deps.conversations.history(conversationId)
    const refs: AttachmentRef[] = []
    for (const m of history) {
      if (m.role === 'user' && m.attachments?.length) refs.push(...m.attachments)
    }
    return refs
  }

  return {
    async listUploads(conversationId) {
      // The persisted attachment refs are the source of truth (they survive reloads); the memory
      // bytes only decide whether download/preview work for each row.
      const refs = await storedAttachments(conversationId)
      const seen = new Set<string>()
      return refs.filter((r) => !seen.has(r.relative_path) && (seen.add(r.relative_path), true))
    },

    async listFiles(conversationId, subdir) {
      const prefix = normalizeSubdir(subdir)
      if (prefix === 'uploads/' || prefix === '') {
        const rows = (await this.listUploads(conversationId)).map((r) => ({
          relative_path: r.relative_path,
          name: r.original_name ?? basename(r.relative_path),
          mime: r.mime ?? undefined,
        }))
        if (prefix === 'uploads/') return rows
        // Root listing: uploads plus workspace files (no other subdirs exist in v1).
        const ws = await this.listFiles(conversationId, 'workspace/')
        return [...rows, ...ws]
      }
      if (prefix === 'workspace/') {
        // Source of truth = the tool ledger: the file path only ever lives in the write-tool input
        // (docs/piano-fase-5-dock.md T2). Deduped, successful writes only, oldest first.
        const ledger = await this.toolLedger(conversationId)
        const seen = new Set<string>()
        const rows: SessionFileRow[] = []
        for (const e of ledger) {
          if (!e.ok || !e.path || !WRITE_TOOLS.has(String(e.tool).toLowerCase())) continue
          if (seen.has(e.path)) continue
          seen.add(e.path)
          rows.push({ relative_path: e.path, name: basename(e.path), mime: mimeFromPath(e.path) })
        }
        return rows
      }
      return []
    },

    async upload(conversationId, file, onProgress) {
      // No real storage yet: read the bytes so callers get a working ref + preview immediately,
      // mirroring what the composer does for turn attachments (uploads/<name> layout).
      const bytes = new Uint8Array(await file.arrayBuffer())
      onProgress?.(1)
      const ref: AttachmentRef = {
        relative_path: `uploads/${basename(file.name)}`,
        original_name: file.name,
        mime: file.type || undefined,
      }
      this.recordUpload(conversationId, ref, bytes)
      return ref
    },

    recordUpload(conversationId, ref, bytes) {
      uploadsOf(conversationId).set(ref.relative_path, { ref, bytes })
      // Drop the stale object URL of a replaced upload so blob URLs do not pile up.
      const cached = urlCache.get(conversationId)?.get(ref.relative_path)
      if (cached) {
        URL.revokeObjectURL(cached)
        urlCache.get(conversationId)!.delete(ref.relative_path)
      }
    },

    downloadUrl(conversationId, relativePath) {
      // Blob URL from the stored bytes; null for workspace rows (no bytes until Phase 6).
      const upload = uploads.get(conversationId)?.get(relativePath)
      if (!upload) return null
      let byPath = urlCache.get(conversationId)
      if (!byPath) {
        byPath = new Map()
        urlCache.set(conversationId, byPath)
      }
      const cached = byPath.get(relativePath)
      if (cached) return cached
      const blob = new Blob([upload.bytes.slice().buffer as ArrayBuffer], { type: upload.ref.mime ?? 'application/octet-stream' })
      const url = URL.createObjectURL(blob)
      byPath.set(relativePath, url)
      return url
    },

    async readText(conversationId, relativePath) {
      const bytes = await this.readBytes(conversationId, relativePath)
      if (!bytes) throw new Error(`file not available: ${relativePath}`)
      return new TextDecoder().decode(bytes)
    },

    async readBytes(conversationId, relativePath) {
      return uploads.get(conversationId)?.get(relativePath)?.bytes ?? null
    },

    async toolLedger(conversationId) {
      // Flatten the tool segments of every stored assistant message, oldest first (the history is
      // returned in sequence order). `chars`/`dur_ms` were not persisted: omitted (the panel shows
      // what it has — name, path, state).
      const history = await deps.conversations.history(conversationId)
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
    },

    reset() {
      for (const byPath of urlCache.values()) {
        for (const url of byPath.values()) URL.revokeObjectURL(url)
      }
      uploads.clear()
      urlCache.clear()
    },
  }
}
