/**
 * In-memory `permissions` port for the browser preview and the tests.
 *
 * Role: stands in for `src-tauri/src/permissions/` outside the desktop app, where there is no agent to
 * control and no system dialog: it only keeps what the menu sets, so the menu can be tried and tested.
 */
import type { PermissionsPort } from '@/data/permissions'
import type { ChatPermissions, PermissionGrant } from '@/domain/permissions'

/** `Omit` that keeps the members of a union apart. */
type WithoutId<T> = T extends unknown ? Omit<T, 'id'> : never

/**
 * @param options.pick stands for the system dialog: the chosen path, or null when it is closed
 */
export function createMemoryPermissions(
  options: { pick?: (directory: boolean) => Promise<string | null> } = {},
): PermissionsPort {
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
    async addPath(id, directory, access) {
      const path = (await options.pick?.(directory)) ?? null
      return path === null ? null : add(id, { kind: 'path', path, directory, access })
    },
    revoke: async (id, grantId) => write(id, { grants: read(id).grants.filter((g) => g.id !== grantId) }),
    subscribe(onChange) {
      listeners.add(onChange)
      return () => void listeners.delete(onChange)
    },
  }
}
