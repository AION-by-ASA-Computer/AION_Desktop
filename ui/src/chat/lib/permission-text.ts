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
  return `desktop.permissions.card.${request.kind === 'path' ? (request.access ?? 'read') : request.kind}`
}

/** Short name of what was asked, for the one-line notice that remains in the chat. */
export function permissionSubject(request: PermissionRequest): string {
  if (request.kind === 'command') return visibleText(request.command ?? '')
  if (request.kind === 'path' || request.kind === 'apply' || request.kind === 'locked') return visibleText(request.path ?? '')
  if (request.kind === 'packages') return visibleText((request.packages ?? []).join(', '))
  return request.tool
}
