/**
 * Icon tiles of the Plugins screen: the square "app icon" that identifies a plugin in the gallery and at the
 * top of its detail page.
 *
 * Role: the original logo whenever there is one: AION's own, Gmail's and Microsoft's for the verified plugins, the
 * icon the shell found (`icons.rs`) for marketplace entries and imported plugins. Without one, an installed plugin
 * gets the icon of what it contains (a sparkle for the user's own skills, a server for an MCP-only plugin, a package
 * otherwise, a warning when damaged) and a marketplace entry a lettered tile tinted from its name.
 * Purely presentational.
 * Used by: `PluginTiles.tsx`, `PluginReader.tsx`.
 */
import { Package, Server, Sparkles, TriangleAlert } from 'lucide-react'

import { BUILTIN_PLUGIN_ID, PERSONAL_PLUGIN_ID } from '@/data/plugins'
import type { PluginInfo } from '@/domain/entities'
import { cn } from '@/lib/cn'
import { isMcpOnly } from './plugin-tree'
import { verifiedOf, type VerifiedPlugin } from './verified-catalog'

/** Tile sizes: 40px on the installed shelf, 52px in the boxes to discover, 64px at the top of a page. */
const SIZE = { md: 'h-10 w-10 rounded-xl [&>svg]:h-5 [&>svg]:w-5', lg: 'h-[52px] w-[52px] rounded-[14px] [&>svg]:h-6 [&>svg]:w-6', xl: 'h-16 w-16 rounded-[18px] text-[24px] [&>svg]:h-8 [&>svg]:w-8' } as const

/** A downloaded icon (a `data:` URL from the shell) on a white tile, so transparent logos read in dark mode. */
function ImageTile({ src, size }: { src: string; size: keyof typeof SIZE }) {
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center justify-center overflow-hidden bg-white ring-1 ring-inset ring-black/10', SIZE[size])}>
      <img src={src} alt="" className="h-full w-full object-contain" draggable={false} />
    </span>
  )
}

/** Soft tints for lettered tiles; the name picks one, so an entry keeps its colour between visits. */
const LETTER_TINTS = [
  'bg-sky-500/15 text-sky-800 dark:text-sky-200',
  'bg-violet-500/15 text-violet-800 dark:text-violet-200',
  'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200',
  'bg-amber-500/15 text-amber-800 dark:text-amber-200',
  'bg-rose-500/15 text-rose-800 dark:text-rose-200',
  'bg-teal-500/15 text-teal-800 dark:text-teal-200',
] as const

/**
 * Tile of a marketplace entry: its icon when the shell found one, else its first letter on a tint derived from
 * the name. Decorative: the name always sits next to it.
 */
export function EntryGlyph({ name, icon, size = 'md' }: { name: string; icon?: string; size?: keyof typeof SIZE }) {
  if (icon) return <ImageTile src={icon} size={size} />
  let hash = 0
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center justify-center text-[15px] font-semibold ring-1 ring-inset ring-foreground/[0.06]', SIZE[size], LETTER_TINTS[hash % LETTER_TINTS.length])}>
      {(name.match(/[a-z0-9]/i)?.[0] ?? '?').toUpperCase()}
    </span>
  )
}

/**
 * Tile of an installed plugin. Decorative: the plugin name always sits next to it.
 *
 * @param icon the icon the shell found for it, when any; a damaged plugin ignores it
 */
export function PluginGlyph({ plugin, icon, size = 'md' }: { plugin: PluginInfo; icon?: string; size?: keyof typeof SIZE }) {
  if (icon && !plugin.error) return <ImageTile src={icon} size={size} />
  const brand = verifiedOf(plugin.id)
  if (brand && !plugin.error) return <BrandGlyph entry={brand} size={size} />
  // The app's own icon, the same file as the window's.
  if (plugin.id === BUILTIN_PLUGIN_ID && !plugin.error) return <ImageTile src="/favicon.png" size={size} />
  // Pick tint and icon from what the plugin is; a damaged plugin always shows the warning first.
  const [Icon, tint] = plugin.error
    ? [TriangleAlert, 'bg-amber-500/15 text-amber-700 dark:text-amber-300']
    : plugin.id === PERSONAL_PLUGIN_ID
      ? [Sparkles, 'bg-violet-500/15 text-violet-700 dark:text-violet-300']
      : isMcpOnly(plugin)
        ? [Server, 'bg-sky-500/15 text-sky-700 dark:text-sky-300']
        : [Package, 'bg-foreground/[0.07] text-foreground/80']
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center justify-center ring-1 ring-inset ring-foreground/[0.06]', SIZE[size], tint)}>
      <Icon />
    </span>
  )
}

/**
 * Logo of a verified plugin, as its owner draws it: the products are named and shown only to say what the plugin
 * connects to. Decorative: the name always follows.
 */
export function BrandGlyph({ entry, size = 'md' }: { entry: VerifiedPlugin; size?: keyof typeof SIZE }) {
  return (
    <span aria-hidden className={cn('flex shrink-0 items-center justify-center bg-white ring-1 ring-inset ring-black/10', SIZE[size])}>
      {entry.id === 'gmail' ? (
        <svg viewBox="52 42 88 66">
          <path fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />
          <path fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />
          <path fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />
          <path fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />
          <path fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />
        </svg>
      ) : (
        <svg viewBox="0 0 21 21">
          <path fill="#f25022" d="M0 0h10v10H0z" />
          <path fill="#7fba00" d="M11 0h10v10H11z" />
          <path fill="#00a4ef" d="M0 11h10v10H0z" />
          <path fill="#ffb900" d="M11 11h10v10H11z" />
        </svg>
      )}
    </span>
  )
}
