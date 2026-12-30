/**
 * Mark of a tab in the browser bar: the initial of its site on a colour of its own, a globe for a blank tab, a
 * spinner while it loads.
 *
 * The shell does not send the real icons of the sites, and fetching them from here would contact those sites from
 * outside the agent browser: an initial with a steady colour is enough to tell a few tabs apart.
 * Used by: `AddressField.tsx` and `BrowserTabs.tsx`. Decorative: the name is always next to it or on its button.
 */
import { Globe, Loader2 } from 'lucide-react'

import { siteMark } from './site'

export function SiteMark({ url, loading }: { url: string; loading: boolean }) {
  if (loading) return <Loader2 size={16} className="shrink-0 animate-spin text-muted-foreground" aria-hidden />
  const mark = siteMark(url)
  if (!mark) return <Globe size={16} className="shrink-0 text-muted-foreground" aria-hidden />
  return (
    <span
      aria-hidden
      className="flex size-4 shrink-0 items-center justify-center rounded-[5px] text-[10px] font-bold leading-none text-white"
      // Dark enough for a white letter on every hue.
      style={{ background: `hsl(${mark.hue} 50% 32%)` }}
    >
      {mark.letter}
    </span>
  )
}
