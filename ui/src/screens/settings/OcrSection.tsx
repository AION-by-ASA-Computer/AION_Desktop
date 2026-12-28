/**
 * "OCR" section of Settings: placeholder page until AION has OCR.
 *
 * Role: shows what OCR does (a photographed receipt next to the text read from it) and says that it is not
 * available yet. It has no controls on purpose: a switch that does nothing would mislead. The engine and its
 * options will be set here once the OCR tools exist (docs/piano-lettura-documenti.md lists OCR as a separate
 * topic; until then a document without text ends in the `no_text` outcome).
 */
import { ArrowRight } from 'lucide-react'

import { useT } from '@/i18n/use-t'
import { SettingsGroup, SettingsRow } from './parts'

export function OcrSection() {
  const t = useT()
  const text = (key: string) => t(`desktop.settings.ocr.${key}`)
  /** Lines of the example receipt, the same on the paper and in the text. */
  const lines = [text('sample_1'), text('sample_2'), text('sample_3')]
  const total = text('sample_total')
  return (
    <>
      {/* The picture is an illustration: the words below it say the same thing. */}
      <div aria-hidden className="st-stage flex items-center justify-center gap-6 px-8 py-10 @4xl:gap-10">
        <div className="st-sheet w-44 shrink-0 px-5 py-5 text-[0.86rem] leading-relaxed">
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
          <p className="mt-3 border-t border-dashed border-black/40 pt-2 font-semibold">{total}</p>
        </div>
        <ArrowRight className="h-6 w-6 shrink-0 text-foreground/60" />
        <div className="w-52 min-w-0 rounded-2xl bg-popover px-5 py-4 text-sm leading-relaxed shadow-lg ring-1 ring-foreground/10">
          {/* Marked like a selection: what a scan does not allow and OCR makes possible. */}
          {[...lines, total].map((line) => (
            <p key={line}>
              <span className="box-decoration-clone rounded-[3px] bg-primary/20 px-1 py-0.5">{line}</span>
            </p>
          ))}
        </div>
      </div>
      <SettingsGroup>
        <SettingsRow title={text('today_title')} hint={text('today')} />
        <SettingsRow title={text('what_title')} hint={text('what_body')}>
          <p className="rounded-full bg-foreground/[0.09] px-3 py-1.5 text-xs font-medium">{text('status')}</p>
        </SettingsRow>
      </SettingsGroup>
    </>
  )
}
