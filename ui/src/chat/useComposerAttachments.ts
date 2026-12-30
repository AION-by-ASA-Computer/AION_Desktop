/**
 * Composer attachment state: picking/dropping files, reading/uploading them, retry and removal.
 *
 * Role: React side of `lib/composer-attachments` (rules live there). Images are read with
 * `FileReader` (real progress numbers for large ones); text files and, in the shell, images too
 * are uploaded to the chat folder through the `files` port. Refused files are counted by reason
 * (`rejected`) so the composer can explain why (unsupported type vs old Office format).
 * Used by: `ChatView` (which passes the result to `Composer`).
 */
import { useCallback, useRef, useState } from 'react'

import { isTauri } from '@tauri-apps/api/core'

import {
  base64FromDataUrl,
  partitionAttachable,
  processAttachment,
  sendBlockedByAttachments,
  toTurnAttachments,
  type AttachmentIO,
  type PendingAttachment,
  type RejectedCounts,
} from '@/chat/lib/composer-attachments'
import type { FilesPort } from '@/data/files'
import { randomUUID } from '@/lib/uuid'

const NO_REJECTIONS: RejectedCounts = { unsupported: 0, notReadable: 0 }

/** Read a file to base64 with FileReader so the ring gets real progress. */
function readBase64(file: File, onProgress: (percent: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.round((e.loaded / e.total) * 100))
    }
    reader.onerror = () => reject(reader.error ?? new Error('read failed'))
    reader.onload = () => resolve(base64FromDataUrl(String(reader.result ?? '')))
    reader.readAsDataURL(file)
  })
}

export type ComposerAttachments = {
  items: PendingAttachment[]
  /** Files refused by the last pick/drop, by reason (all 0 when none). */
  rejected: RejectedCounts
  blocked: boolean
  add: (files: File[]) => void
  retry: (id: string) => void
  remove: (id: string) => void
  /** Drop everything (after a send). */
  clear: () => void
  /** Chips + image bytes for the next turn. */
  forTurn: () => ReturnType<typeof toTurnAttachments>
}

/**
 * Hook holding the pending attachments of one composer.
 *
 * @param conversationId chat the files are uploaded to (uploads can precede the first message)
 * @param files the `files` port that stores uploads
 */
export function useComposerAttachments(conversationId: string, files: Pick<FilesPort, 'upload'>): ComposerAttachments {
  const [items, setItems] = useState<PendingAttachment[]>([])
  const [rejected, setRejected] = useState<RejectedCounts>(NO_REJECTIONS)
  // Keep the File objects out of React state (they are not serialisable and never change).
  const filesRef = useRef(new Map<string, File>())

  const patch = useCallback((id: string, change: Partial<PendingAttachment>) => {
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, ...change } : i)))
  }, [])

  /** Process one file (read and/or upload), mirroring progress and the outcome into its item. */
  const read = useCallback(
    (id: string, file: File) => {
      // Only the shell stores images on disk; the in-memory store is fed by the chat adapter.
      const io: AttachmentIO = {
        readBase64,
        upload: (f, onProgress) => files.upload(conversationId, f, onProgress),
        persistImages: isTauri(),
      }
      patch(id, { status: 'reading', progress: 0, error: undefined })
      void processAttachment(file, io, (progress) => patch(id, { progress })).then((result) => patch(id, result))
    },
    [patch, files, conversationId],
  )

  const add = useCallback(
    (picked: File[]) => {
      const { accepted, rejected: refused } = partitionAttachable(picked)
      setRejected(refused)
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
    setRejected(NO_REJECTIONS)
  }, [])

  const forTurn = useCallback(() => toTurnAttachments(items), [items])

  return { items, rejected, blocked: sendBlockedByAttachments(items), add, retry, remove, clear, forTurn }
}
