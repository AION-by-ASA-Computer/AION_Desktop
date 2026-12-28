/**
 * "Preferences" section of Settings: theme, font, text size and language of the UI.
 *
 * Role: edits the per-device stores of `lib/theme/` and `i18n/`. Every change applies at once to the whole
 * app, which is therefore its own preview; the themes also have a miniature, to know them before choosing.
 * Theme and language are in the profile menu too, as shortcuts to the same stores.
 */
import { Check } from 'lucide-react'
import { useId, useState } from 'react'

import { getLocale, setLocale } from '@/i18n/i18n-store'
import { LOCALE_OPTIONS } from '@/i18n/locale-options'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import {
  CHAT_FONT_SIZE_DEFAULT,
  CHAT_FONT_SIZE_MAX,
  CHAT_FONT_SIZE_MIN,
  CHAT_FONT_SIZE_STEP,
  clampChatFontSize,
  useChatFontSize,
} from '@/lib/theme/chat-font-scale'
import { useThemePreference, type ThemePreference } from '@/lib/theme/chat-theme'
import { UI_FONTS, useUiFont, type UiFont } from '@/lib/theme/ui-font'
import { SegmentedChoice, SettingsGroup, SettingsRow } from './parts'

/** Names of the fonts: proper names, so the same in every language. */
const FONT_NAME: Record<UiFont, string> = { inter: 'Inter', system: 'System UI', serif: 'Georgia' }

const THEMES: readonly ThemePreference[] = ['light', 'dark', 'system']
/** Every size the user can pick, for the ticks between the two buttons. */
const SIZES = Array.from(
  { length: (CHAT_FONT_SIZE_MAX - CHAT_FONT_SIZE_MIN) / CHAT_FONT_SIZE_STEP + 1 },
  (_, i) => CHAT_FONT_SIZE_MIN + i * CHAT_FONT_SIZE_STEP,
)

/** A tiny window of AION in a theme: sidebar with its red button, a message, the answer and the composer. */
function Miniature({ className }: { className?: string }) {
  return (
    <span className={cn('st-mini', className)}>
      <i>
        <b />
        <b />
        <b />
        <b className="w-2/3" />
      </i>
      <div>
        <b className="me" />
        <b />
        <b className="w-4/5" />
        <b className="w-1/2" />
        <b className="box" />
      </div>
    </span>
  )
}

/** The three themes as pictures; native radio buttons, like `SegmentedChoice`. */
function ThemePicker({ label, value, onChange, nameOf }: {
  label: string
  value: ThemePreference
  onChange: (value: ThemePreference) => void
  nameOf: (value: ThemePreference) => string
}) {
  const name = useId()
  return (
    <div role="radiogroup" aria-label={label} className="grid grid-cols-3 gap-4">
      {THEMES.map((theme) => {
        const chosen = theme === value
        return (
          <label key={theme} className="group cursor-pointer">
            <input type="radio" name={name} value={theme} checked={chosen} onChange={() => onChange(theme)} className="peer sr-only" />
            <span
              aria-hidden
              className={cn(
                'relative block aspect-[16/10] overflow-hidden rounded-2xl outline-2 outline-offset-[3px] transition-[outline-color] peer-focus-visible:ring-2 peer-focus-visible:ring-ring peer-focus-visible:ring-offset-8 peer-focus-visible:ring-offset-background',
                chosen ? 'outline-primary' : 'outline-transparent group-hover:outline-foreground/20',
              )}
            >
              <Miniature className={theme === 'light' ? 'light' : undefined} />
              {theme === 'system' ? <Miniature className="light half" /> : null}
              {/* Outline of the window: a white one would vanish on a white page. */}
              <span className="absolute inset-0 rounded-2xl ring-1 ring-inset ring-foreground/15" />
            </span>
            <span className={cn('mt-3 flex items-center justify-center gap-1.5 text-sm font-medium', !chosen && 'text-muted-foreground group-hover:text-foreground')}>
              {chosen ? <Check className="h-4 w-4 text-primary dark:text-red-400" aria-hidden /> : null}
              {nameOf(theme)}
            </span>
          </label>
        )
      })}
    </div>
  )
}

/**
 * The text size as a number, next to the two buttons.
 *
 * What is being typed is kept apart from the size: "1" on the way to "16" is not a size yet, and must neither be
 * applied nor corrected under the user's fingers. Leaving the field brings it back to the size in use.
 */
function SizeInput({ label, size, onChange }: { label: string; size: number; onChange: (size: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null)
  /** Ends the typing; a number beyond the limits becomes the nearest size allowed. */
  const commit = () => {
    if (draft?.trim()) onChange(clampChatFontSize(Number(draft)))
    setDraft(null)
  }
  return (
    <label className="flex items-center gap-2 text-sm text-muted-foreground">
      <input
        type="number"
        aria-label={label}
        min={CHAT_FONT_SIZE_MIN}
        max={CHAT_FONT_SIZE_MAX}
        step={CHAT_FONT_SIZE_STEP}
        value={draft ?? size}
        onChange={(e) => {
          setDraft(e.target.value)
          const typed = Number(e.target.value)
          if (typed === clampChatFontSize(typed)) onChange(typed)
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
        className="focus-ring h-12 w-20 rounded-[14px] bg-foreground/[0.07] px-3 text-center font-semibold tabular-nums text-foreground"
      />
      px
    </label>
  )
}

const SIZE_BUTTON =
  'focus-ring flex h-10 w-10 items-center justify-center rounded-[10px] font-semibold leading-none transition-colors hover:bg-foreground/10 disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent'

export function PreferencesSection() {
  // Subscribes to language changes too, so `getLocale` below is always current.
  const t = useT()
  const [theme, setTheme] = useThemePreference()
  const [font, setFont] = useUiFont()
  const [size, setSize] = useChatFontSize()
  const text = (key: string, vars?: Record<string, string | number>) => t(`desktop.settings.preferences.${key}`, vars)

  return (
    <>
      <section>
        <h2 className="mb-4 text-base font-semibold tracking-tight">{text('theme')}</h2>
        <ThemePicker label={text('theme')} value={theme} onChange={setTheme} nameOf={(value) => text(`theme_${value}`)} />
      </section>

      <SettingsGroup title={text('text')}>
        <SettingsRow title={text('font')} hint={text('font_hint')}>
          <SegmentedChoice
            label={text('font')}
            value={font}
            onChange={setFont}
            choices={UI_FONTS.map((value) => ({ value, label: FONT_NAME[value], font: value }))}
          />
        </SettingsRow>
        <SettingsRow title={text('size')} hint={text('size_hint')}>
          {/* Buttons rather than a slider: the page grows with the text, and a slider would move under the pointer. */}
          <div className="flex flex-wrap items-center gap-3">
            {size !== CHAT_FONT_SIZE_DEFAULT ? (
              <button
                type="button"
                onClick={() => setSize(CHAT_FONT_SIZE_DEFAULT)}
                className="focus-ring rounded-md px-1.5 py-1 text-sm text-muted-foreground underline decoration-foreground/30 underline-offset-4 hover:text-foreground"
              >
                {text('size_reset')}
              </button>
            ) : null}
            <div role="group" aria-label={text('size')} className="flex items-center rounded-[14px] bg-foreground/[0.07] p-1">
              <button
                type="button"
                className={cn(SIZE_BUTTON, 'text-sm')}
                aria-label={text('size_smaller')}
                disabled={size <= CHAT_FONT_SIZE_MIN}
                onClick={() => setSize(size - CHAT_FONT_SIZE_STEP)}
              >
                A
              </button>
              <span aria-hidden className="flex items-center gap-1 px-2">
                {SIZES.map((s) => (
                  <span key={s} className={cn('h-1.5 w-1.5 rounded-full transition-colors', s <= size ? 'bg-foreground' : 'bg-foreground/20')} />
                ))}
              </span>
              <button
                type="button"
                className={cn(SIZE_BUTTON, 'text-xl')}
                aria-label={text('size_larger')}
                disabled={size >= CHAT_FONT_SIZE_MAX}
                onClick={() => setSize(size + CHAT_FONT_SIZE_STEP)}
              >
                A
              </button>
              <output aria-live="polite" className="sr-only">
                {text('size_value', { size })}
              </output>
            </div>
            <SizeInput label={text('size_pixels')} size={size} onChange={setSize} />
          </div>
        </SettingsRow>
        <SettingsRow title={text('language')} hint={text('language_hint')}>
          <SegmentedChoice
            label={text('language')}
            value={getLocale()}
            onChange={setLocale}
            choices={LOCALE_OPTIONS.map(({ code, name }) => ({ value: code, label: name }))}
          />
        </SettingsRow>
      </SettingsGroup>
    </>
  )
}
