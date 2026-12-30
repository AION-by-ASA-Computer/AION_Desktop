/**
 * The address field of the browser bar: which page is shown and, while somebody else drives, who and what they do.
 *
 * At rest it reads as a place: the mark of the site, its name, then the rest of the address in a softer colour.
 * With the focus it is a plain input with the full address, ready to be replaced. The input is always there, under
 * the readable text, so a click, the Tab key and a screen reader find an ordinary field.
 *
 * While the agent drives, the text says what it is doing and the field takes its colour; while the user drives, it
 * says so before the address. The state changes inside a field of fixed height on purpose: a banner that comes and
 * goes would resize the page (`browser_screen_resize`) at every turn of the agent.
 * Rendered by `BrowserBar.tsx`.
 */
import { useRef, useState, type FormEvent, type ReactNode } from 'react'

import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { siteAddress } from './site'
import { SiteMark } from './SiteMark'

/** Who drives, when it is worth saying. */
export type DriveStatus =
  /** `short` is for a narrow field, `text` for a wide one and for screen readers. */
  { by: 'agent'; text: string; short: string } | { by: 'user'; text: string; short: string }

interface Props {
  url: string
  /** Title of the page, as a tooltip. */
  title: string
  loading: boolean
  disabled: boolean
  status: DriveStatus | null
  /** Buttons at the end of the field. */
  children: ReactNode
  /** The user starts (true) or ends (false) writing an address. */
  onEditing: (editing: boolean) => void
  /** The user asks for an address, a site or a search. Called before `onEditing(false)`. */
  onNavigate: (address: string) => void
}

export function AddressField({ url, title, loading, disabled, status, children, onEditing, onNavigate }: Props) {
  const t = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  /** What the user is writing; null at rest, when the field follows the page. */
  const [draft, setDraft] = useState<string | null>(null)
  const place = siteAddress(url)

  const submit = (e: FormEvent) => {
    e.preventDefault()
    const address = (draft ?? '').trim()
    if (!address) return
    onNavigate(address)
    inputRef.current?.blur()
  }

  return (
    <form
      onSubmit={submit}
      title={title || undefined}
      className={cn(
        '@container/field relative flex h-[34px] min-w-0 flex-1 items-center rounded-xl pr-[3px] transition-[background-color,box-shadow] duration-200',
        // The ring belongs to the field, but only for the input: the buttons in it have their own.
        'has-[input:focus]:bg-background has-[input:focus]:ring-2 has-[input:focus]:ring-primary',
        status?.by === 'agent' ? 'bg-primary/[0.11]' : status?.by === 'user' ? 'bg-warning/[0.16]' : 'bg-foreground/[0.055] hover:bg-foreground/[0.08]',
        disabled && 'opacity-60',
      )}
    >
      <div className="relative h-full min-w-0 flex-1">
        <input
          ref={inputRef}
          value={draft ?? url}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => {
            setDraft(url)
            onEditing(true)
            e.target.select()
          }}
          onBlur={() => {
            setDraft(null)
            onEditing(false)
          }}
          onKeyDown={(e) => {
            // Esc gives up: the field goes back to the page that is shown.
            if (e.key === 'Escape') e.currentTarget.blur()
          }}
          disabled={disabled}
          placeholder={t('browser.address_placeholder')}
          aria-label={t('browser.address')}
          spellCheck={false}
          autoComplete="off"
          className="peer absolute inset-0 h-full w-full rounded-xl bg-transparent pl-3 pr-2 text-[0.9rem] text-foreground opacity-0 outline-none placeholder:text-muted-foreground focus:opacity-100"
        />
        {/* What is read at rest. It lets every click through to the input. */}
        <div aria-hidden className="pointer-events-none flex h-full min-w-0 items-center gap-2 pl-2.5 pr-2 text-[0.9rem] peer-focus:invisible">
          {/* In the narrowest panel who drives matters more than the mark and the address. */}
          <span className={cn('flex shrink-0', status && '@max-[190px]/field:hidden')}>
            <SiteMark url={url} loading={loading} />
          </span>
          {status ? (
            <span className={cn('truncate font-medium', status.by === 'agent' ? 'text-[hsl(var(--browser-agent-text))]' : 'shrink-0 text-[hsl(var(--browser-user-text))]')}>
              <span className="@min-[340px]/field:hidden">{status.short}</span>
              <span className="hidden @min-[340px]/field:inline">{status.text}</span>
            </span>
          ) : null}
          {status?.by === 'agent' ? null : place ? (
            <span className={cn('min-w-0 truncate text-muted-foreground', status && '@max-[190px]/field:hidden')}>
              {place.insecure ? <span className="font-medium text-[hsl(var(--browser-user-text))]">http://</span> : null}
              <span className={cn(!status && 'font-medium text-foreground')}>{place.site}</span>
              {place.rest}
            </span>
          ) : (
            <span className={cn('truncate text-muted-foreground', status && '@max-[190px]/field:hidden')}>{t('browser.address_placeholder')}</span>
          )}
        </div>
      </div>
      {/* Always mounted: a live region that appears together with its text is not announced. */}
      <span role="status" className="sr-only">
        {status?.text}
      </span>
      {children}
    </form>
  )
}
