/**
 * Menu of the Settings screen: a floating bubble with the sections, and a smaller bubble behind the open one.
 *
 * Role: rendered by `SettingsPage`. It is a column next to the section and, when the screen is narrow, a bar
 * above it. The inner bubble is a single element that moves to the open section: it is measured instead of
 * computed because the entries change size with the text size, the font, the language and the layout.
 */
import { useLayoutEffect, useRef, useState } from 'react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { Link } from '@/router'
import { SETTINGS_SECTIONS, type SettingsSectionId } from './sections'

interface Box {
  x: number
  y: number
  width: number
  height: number
}

export function SettingsMenu({ current }: { current: SettingsSectionId }) {
  const t = useT()
  const list = useRef<HTMLUListElement>(null)
  const [box, setBox] = useState<Box | null>(null)
  // The first position is taken without moving there from the corner; only later ones are animated.
  const [ready, setReady] = useState(false)

  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    const measure = () => {
      const entry = el.querySelector<HTMLElement>('[aria-current="page"]')
      if (entry) setBox({ x: entry.offsetLeft, y: entry.offsetTop, width: entry.offsetWidth, height: entry.offsetHeight })
    }
    measure()
    const frame = requestAnimationFrame(() => setReady(true))
    // The entries are observed too: a longer label can move them without resizing the list.
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const entry of el.querySelectorAll('a')) observer.observe(entry)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [current])

  return (
    <nav
      aria-label={t('sidebar.settings')}
      // Same recipe as the app's floating sidebar (`shell/AppShell.tsx`), so the two read as one family.
      className="sticky top-4 z-10 w-fit max-w-full shrink-0 self-start rounded-3xl border border-black/[0.08] bg-sidebar p-2 shadow-xl dark:border-white/[0.09] @4xl:top-8 @4xl:w-56"
    >
      <ul ref={list} className="relative flex flex-wrap gap-1 @4xl:flex-col">
        {box ? (
          <li
            aria-hidden
            className={cn('st-bubble', ready && 'ready')}
            style={{ transform: `translate(${box.x}px, ${box.y}px)`, width: box.width, height: box.height }}
          />
        ) : null}
        {SETTINGS_SECTIONS.map(({ id, icon: Icon }) => {
          const active = id === current
          return (
            <li key={id}>
              <Link
                href={`/settings/${id}`}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'focus-ring group relative flex items-center gap-3 rounded-2xl px-3 py-2.5 text-sm font-medium transition-colors',
                  active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <Icon className={cn('h-[1.15em] w-[1.15em] shrink-0 transition-colors', active && 'text-primary dark:text-red-400')} aria-hidden />
                <span className="whitespace-nowrap">{t(`desktop.settings.sections.${id}.title`)}</span>
              </Link>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
