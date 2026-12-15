/**
 * Composer attachment state: picking/dropping images, reading them to base64, retry and removal.
 *
 * Role: React side of `lib/composer-attachments` (rules live there). Reading uses `FileReader` so
 * the progress ring has real numbers for large images. Files other than images are rejected with a
 * message (`rejectedCount`) because pi cannot take them (see composer-attachments header).
 * Used by: `Composer`.
 */
import { useCallback, useRef, useState } from 'react'

import {
  base64FromDataUrl,
  partitionAttachable,
  sendBlockedByAttachments,
  toTurnAttachments,
  type PendingAttachment,
} from '@/chat/lib/composer-attachments'
import { randomUUID } from '@/lib/uuid'

export type ComposerAttachments = {
  items: PendingAttachment[]
  /** Files refused by the last pick/drop (not images, or too large); 0 when none. */
  rejectedCount: number
  blocked: boolean
  add: (files: File[]) => void
  retry: (id: string) => void
  remove: (id: string) => void
  /** Drop everything (after a send). */
  clear: () => void
  /** Chips + image bytes for the next turn. */
  forTurn: () => ReturnType<typeof toTurnAttachments>
}

/** Hook holding the pending attachments of one composer. */
export function useComposerAttachments(): ComposerAttachments {
  const [items, setItems] = useState<PendingAttachment[]>([])
  const [rejectedCount, setRejectedCount] = useState(0)
  // Keep the File objects out of React state (they are not serialisable and never change).
  const filesRef = useRef(new Map<string, File>())

  const patch = useCallback((id: string, change: Partial<PendingAttachment>) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...change } : i)))
  }, [])

  /** Read one file to base64, reporting progress. */
  const read = useCallback(
    (id: string, file: File) => {
      const reader = new FileReader()
      reader.onprogress = (e) => {
        if (e.lengthComputable) patch(id, { progress: Math.round((e.loaded / e.total) * 100) })
      }
      reader.onerror = () => patch(id, { status: 'error' })
      reader.onload = () =>
        patch(id, { status: 'done', progress: 100, data: base64FromDataUrl(String(reader.result ?? '')) })
      patch(id, { status: 'reading', progress: 0 })
      reader.readAsDataURL(file)
    },
    [patch],
  )

  const add = useCallback(
    (files: File[]) => {
      const { accepted, rejected } = partitionAttachable(files)
      setRejectedCount(rejected)
      for (const file of accepted) {
        const id = randomUUID()
        filesRef.current.set(id, file)
        setItems((prev) => [
          ...prev,
          { id, file: { name: file.name, type: file.type, size: file.size }, status: 'reading', progress: 0 },
        ])
        read(id, file)
      }
    },
    [read],
  )

  const retry = useCallback(
    (id: string) => {
      const file = filesRef.current.get(id)
      if (file) read(id, file)
    },
    [read],
  )

  const remove = useCallback((id: string) => {
    filesRef.current.delete(id)
    setItems((prev) => prev.filter((i) => i.id !== id))
  }, [])

  const clear = useCallback(() => {
    filesRef.current.clear()
    setItems([])
    setRejectedCount(0)
  }, [])

  const forTurn = useCallback(() => toTurnAttachments(items), [items])

  return { items, rejectedCount, blocked: sendBlockedByAttachments(items), add, retry, remove, clear, forTurn }
}
