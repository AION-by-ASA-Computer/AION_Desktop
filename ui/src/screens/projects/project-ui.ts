/**
 * Shared visual pieces of the "Progetti" screens (project list, project page, side panel, dialogs).
 *
 * Ported from AION_Agents chat-ui (`components/projects/project-ui.tsx`, commit c860fcd, Apache-2.0);
 * see docs/ui-port-manifest.md. Pruned: `PersonAvatar` and the time buckets (no members, no grouped
 * chat list on the desktop); the dialog button classes come from `components/ui/ModalShell`,
 * which already carries the same values. Desktop additions: {@link projectErrorText}, which turns a
 * {@link ProjectError} code into a translated sentence, and {@link formatSize}. The shared component
 * `ProjectSheets` lives in its own file, so this module exports no component
 * (React Fast Refresh needs component modules to export only components).
 *
 * A project has the colour picked by the user, or one derived from its slug (`colorOf` in `agent-look.tsx`), used by its poster and page header;
 * the rest of its page keeps the neutral surfaces of the app.
 */
import { ProjectError } from '@/data/projects'
import { getLocale } from '@/i18n/i18n-store'
import type { useT } from '@/i18n/use-t'

import { secondaryBtn as modalSecondaryBtn } from '@/components/ui/ModalShell'

export { primaryBtn } from '@/components/ui/ModalShell'

/**
 * Secondary button of the project screens: the dialog one from `ModalShell`, laid out as a row so an
 * icon and its label stay on one line in narrow places (side panel, folder field).
 */
export const secondaryBtn = `${modalSecondaryBtn} inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap`

/** Square icon-only button (toolbar, row actions). Callers add `title` + `aria-label`. */
export const iconBtn =
  'focus-ring inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl text-muted-foreground transition hover:bg-muted hover:text-foreground dark:hover:bg-zinc-800'

/** Filled destructive button of the confirmation dialogs. */
export const dangerFilledBtn =
  'focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-destructive px-4 py-2 text-xs font-semibold text-white transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm'

/** Error banner of the project screens. */
export const errorBannerCls =
  'rounded-2xl border border-destructive/40 bg-destructive/10 px-4 py-3 text-xs text-destructive sm:text-sm'

/**
 * Address a project called `name` would get, close enough to choose its colour before it exists: same rule as
 * `slug_base` in `src-tauri/src/projects/store.rs`, without the suffix given to a repeated name.
 */
export function slugPreview(name: string): string {
  const slug = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-/, '')
    .slice(0, 48)
    .replace(/-+$/, '')
  return slug || 'project'
}

/** "1 chat" / "12 chats": `what` picks the pair of texts (`desktop.projects.<what>_one` / `_many`). */
export function countText(t: ReturnType<typeof useT>, what: 'chats' | 'files', count: number): string {
  return count === 1 ? t(`desktop.projects.${what}_one`) : t(`desktop.projects.${what}_many`, { count })
}

/** Up to two initials of a name ("Piano marketing Q3" → "PM"), skipping short link words ("Gara d'appalto" → "GA"). */
export function initials(name: string): string {
  const all = name.trim().split(/[\s_\-.@'’]+/).filter(Boolean)
  // Lower-case words of one or two letters ("di", "d", "of") say nothing, unless too little is left without them.
  const main = all.filter((w) => !/^\p{Ll}{1,2}$/u.test(w))
  const words = main.length >= 2 ? main : all
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase()
  return (words[0]![0]! + words[1]![0]!).toUpperCase()
}

/** "3 giorni fa" / "2 hours ago" in the UI language; empty for a missing date. */
export function formatRelative(iso?: string | null, now: number = Date.now()): string {
  if (!iso) return ''
  const then = new Date(iso).getTime()
  if (Number.isNaN(then)) return ''
  const diffSec = Math.round((then - now) / 1000)
  const abs = Math.abs(diffSec)
  const rtf = new Intl.RelativeTimeFormat(getLocale(), { numeric: 'auto' })
  if (abs < 60) return rtf.format(0, 'second')
  if (abs < 3600) return rtf.format(Math.round(diffSec / 60), 'minute')
  if (abs < 86400) return rtf.format(Math.round(diffSec / 3600), 'hour')
  if (abs < 7 * 86400) return rtf.format(Math.round(diffSec / 86400), 'day')
  // Beyond a week a calendar date reads better than "5 weeks ago".
  return new Date(then).toLocaleDateString(getLocale(), { day: 'numeric', month: 'short', year: 'numeric' })
}

/** "1,2 MB" / "820 KB" in the UI language (files of the project folder). */
export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toLocaleString(getLocale(), { maximumFractionDigits: 1 })} MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/**
 * Translated message for a failed project operation: a known {@link ProjectError} code gets its own
 * sentence (`desktop.projects.errors.<code>`), anything else falls back to its raw message.
 * `maxSoul` fills the limit of `project_soul_too_long`.
 */
export function projectErrorText(err: unknown, t: ReturnType<typeof useT>, maxSoul?: number): string {
  if (err instanceof ProjectError) {
    if (err.code === 'project_soul_too_long') return t('projects_ws.soul_too_long', { max: maxSoul ?? '' })
    return t(`desktop.projects.errors.${err.code}`)
  }
  return err instanceof Error ? err.message : String(err)
}
