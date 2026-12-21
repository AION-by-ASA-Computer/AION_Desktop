/**
 * The permissions of one chat: its mode, the folders attached to it and the actions to change them.
 *
 * Role: state behind `PermissionModeMenu` and the folder chips of `Composer`. The shell owns the truth; here is only its latest copy, read when
 * the chat opens and again whenever the shell reports a change (an answer given on a card, for example).
 * Nothing is remembered for other chats, on purpose: a new chat starts from "ask", or from "auto" when it is created inside a project (decided by the shell).
 * Used by: `ChatView`, which hands the result to `Composer`.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import { useData } from '@/data/data-context'
import { PermissionError } from '@/data/permissions'
import type { ChatPermissions, PermissionMode } from '@/domain/permissions'
import { useT } from '@/i18n/use-t'

export type ChatPermissionsState = {
  /** Undefined until read (or when that failed, see `error`). */
  permissions: ChatPermissions | undefined
  /** Last failure, ready to be shown; null when there is none. */
  error: string | null
  /** Read everything again, to be sure the menu shows what the shell has. */
  refresh: () => void
  setMode: (mode: PermissionMode) => void
  /** Folders attached to the chat (the agent works on the originals), in the order they were attached. */
  folders: { id: string; path: string }[]
  /** Opens the system folder dialog and attaches the pick. */
  attachFolder: () => void
  /** Takes a folder back: `grantId` is the `id` of its entry in `folders`. */
  detachFolder: (grantId: string) => void
}

export function useChatPermissions(conversationId: string): ChatPermissionsState {
  const t = useT()
  const { permissions: port } = useData()
  const [permissions, setPermissions] = useState<ChatPermissions>()
  const [error, setError] = useState<string | null>(null)
  /**
   * Number of the latest request. Reads and writes overlap (each write also causes a read through the
   * event), so an answer that is no longer the latest is dropped: it could show a mode already changed.
   */
  const latest = useRef(0)

  /** Runs one operation of the port and shows the state it returns. Resolves false when it failed. */
  const run = useCallback(
    (operation: () => Promise<ChatPermissions | null>): Promise<boolean> => {
      const mine = ++latest.current
      return operation().then(
        (next) => {
          if (next && mine === latest.current) setPermissions(next)
          return true
        },
        (err: unknown) => {
          const known = err instanceof PermissionError
          const reason = known ? t(`desktop.permissions.errors.${err.code}`) : err instanceof Error ? err.message : String(err)
          setError(known ? reason : t('desktop.permissions.errors.generic', { error: reason }))
          return false
        },
      )
    },
    [t],
  )

  const refresh = useCallback(() => void run(() => port.get(conversationId)), [run, port, conversationId])

  useEffect(() => {
    refresh()
    const stop = port.subscribe((id) => {
      if (id === conversationId) refresh()
    })
    const counter = latest
    return () => {
      stop()
      // Whatever is still running belongs to a chat that is no longer on screen.
      counter.current += 1
    }
  }, [refresh, port, conversationId])

  /** A change asked by the user. Resolves false when it failed (the error is shown). */
  const change = useCallback(
    (operation: () => Promise<ChatPermissions | null>) => {
      setError(null)
      return run(operation)
    },
    [run],
  )

  const folders = (permissions?.grants ?? []).flatMap((g) => (g.kind === 'folder' ? [{ id: g.id, path: g.path }] : []))

  return {
    permissions,
    folders,
    error,
    refresh,
    setMode: (mode) => {
      // Shown at once. If saving fails the menu must not claim a mode that is not the one in force: put the
      // old one back, then read the stored one.
      const before = permissions
      setPermissions((current) => current && { ...current, mode })
      void change(() => port.setMode(conversationId, mode)).then((saved) => {
        if (saved) return
        setPermissions(before)
        refresh()
      })
    },
    attachFolder: () => void change(() => port.attachFolder(conversationId)),
    detachFolder: (grantId) => void change(() => port.detachFolder(conversationId, grantId)),
  }
}
