/**
 * In-memory `permissions` port for the browser preview and the tests.
 *
 * Role: stands in for `src-tauri/src/permissions/` outside the desktop app, where there is no agent to
 * control and no system dialog: it only keeps what the menu and the folder chips set, so they can be tried and
 * tested.
 */
import { AgentWriterError } from '@/data/agent-writer'
import type { PermissionsPort } from '@/data/permissions'
import type { ChatPermissions, PermissionGrant } from '@/domain/permissions'

/** `Omit` that keeps the members of a union apart. */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never

/**
 * @param options.pick stands for the system folder dialog: the chosen path, or null when it is closed
 */
export function createMemoryPermissions(options: { pick?: () => Promise<string | null> } = {}): PermissionsPort {
  const chats = new Map<string, ChatPermissions>()
  const listeners = new Set<(conversationId: string) => void>()
  let nextId = 1

  const read = (id: string): ChatPermissions => chats.get(id) ?? { mode: 'ask', grants: [] }
  const write = (id: string, patch: Partial<ChatPermissions>): ChatPermissions => {
    const next = { ...read(id), ...patch }
    chats.set(id, next)
    for (const listener of listeners) listener(id)
    return next
  }
  const add = (id: string, grant: WithoutId<PermissionGrant>) =>
    write(id, { grants: [...read(id).grants, { ...grant, id: `g${nextId++}` } as PermissionGrant] })

  return {
    get: async (id) => read(id),
    setMode: async (id, mode) => write(id, { mode }),
    async attachFolder(id) {
      const path = (await options.pick?.()) ?? null
      return path === null ? null : add(id, { kind: 'folder', path })
    },
    async detachFolder(id, grantId) {
      const grants = read(id).grants
      const folder = grants.find((g) => g.id === grantId)
      // Like the shell: only a folder can be detached, and it takes with it the card answers inside it.
      if (folder?.kind !== 'folder') return read(id)
      const inside = (path: string) => path === folder.path || path.startsWith(`${folder.path}/`)
      return write(id, {
        grants: grants.filter((g) => g.id !== grantId && !(g.kind === 'path' && inside(g.path))),
      })
    },
    // No pi outside the desktop app, so no model to ask.
    explainCommand: () => Promise.reject(new AgentWriterError('writer_unavailable')),
    subscribe(onChange) {
      listeners.add(onChange)
      return () => void listeners.delete(onChange)
    },
  }
}
