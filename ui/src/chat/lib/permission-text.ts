/**
 * Texts of an approval card taken from the app's own permission request: its title and the short name that
 * stays in the chat once it is answered.
 *
 * Used by: `ElicitationCard`.
 */
import { visibleText } from '@/chat/lib/visible-text'
import type { PermissionRequest } from '@/domain/permissions'

/** Key of the card's title under `desktop.permissions.card`. */
export function permissionTitleKey(request: PermissionRequest): string {
  if (request.kind === 'path') return `desktop.permissions.card.${request.change ?? request.access ?? 'read'}`
  // With a description the title only introduces it: "The agent asks permission to" + the description.
  if (request.kind === 'command' && request.description) return 'desktop.permissions.card.described'
  return `desktop.permissions.card.${request.kind}`
}

/** Short name of what was asked, for the one-line notice that remains in the chat. */
export function permissionSubject(request: PermissionRequest): string {
  if (request.kind === 'command') return visibleText(request.description || (request.command ?? ''))
  if (request.kind === 'path' || request.kind === 'apply' || request.kind === 'locked') return visibleText(request.path ?? '')
  if (request.kind === 'packages') return visibleText((request.packages ?? []).join(', '))
  return request.tool
}
