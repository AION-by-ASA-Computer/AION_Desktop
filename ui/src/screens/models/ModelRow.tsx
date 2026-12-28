/**
 * One model in a list, and the table of its versions.
 *
 * Role: gives every list of the Models section (ready, recommended, Hugging Face) the same row: who made the
 * model, its name and facts, a verdict in words, the actions on the right, an optional detail below. The rows
 * go inside an `st-panel`, which draws the lines between them. A row instead of a table with many columns,
 * because next to the Settings menu there is no room for the columns.
 * Used by: ReadyTab, DiscoverTab, HfBrowser.
 */
import type { ReactNode } from 'react'

import { cn } from '@/lib/cn'
import { EntryGlyph } from '@/screens/plugins/PluginGlyph'
import { formatBytes, formatContext, type QuantAssessment } from '../../backend/models/api'
import { Badge, type T } from './ui'

/**
 * @param developer names the tile, so models of the same maker share its letter and colour
 * @param marks badges and icons right after the name
 * @param facts the line under the name
 * @param onPoint called when the row gets the pointer or the focus
 * @param detail shown under the row, on its whole width
 */
export function ModelRow({ developer, name, marks, facts, children, actions, onPoint, detail }: {
  developer: string
  name: string
  marks?: ReactNode
  facts: ReactNode
  children?: ReactNode
  actions: ReactNode
  onPoint?: () => void
  detail?: ReactNode
}) {
  return (
    <article aria-label={name} onPointerEnter={onPoint} onFocus={onPoint}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-5 py-4">
        <EntryGlyph name={developer} />
        <div className="min-w-48 flex-1">
          <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm font-semibold">
            <span className="break-words [overflow-wrap:anywhere]">{name}</span>
            {marks}
          </h3>
          {facts}
          {children}
        </div>
        <div className="ml-auto shrink-0">{actions}</div>
      </div>
      {detail ? <div className="px-5 pb-5">{detail}</div> : null}
    </article>
  )
}

/** The versions (quantizations) of a model with their figures on this computer; `action` fills the last cell. */
export function VersionTable({ quants, chosen, action, t }: {
  quants: QuantAssessment[]
  /** The version recommended for this computer. */
  chosen: string | null
  action: (q: QuantAssessment) => ReactNode
  t: T
}) {
  const th = 'pb-2 pr-4 font-medium'
  const td = 'py-2 pr-4 whitespace-nowrap'
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-[0.93em] tabular-nums">
        <thead className="text-muted-foreground">
          <tr>
            {(['quant', 'size', 'context', 'where', 'speed'] as const).map((c) => <th key={c} scope="col" className={th}>{t(`desktop.models.col.${c}`)}</th>)}
            <th />
          </tr>
        </thead>
        <tbody>
          {quants.map((q) => (
            <tr key={q.quant_id} className={cn('border-t border-foreground/[0.07]', !q.fits && !q.installed && 'text-muted-foreground')}>
              <td className={cn(td, 'font-medium')}>
                {q.quant_id} {q.quant_id === chosen ? <Badge>{t('desktop.models.recommended')}</Badge> : null}
              </td>
              <td className={td}>{formatBytes(q.size_bytes)}</td>
              <td className={td}>{q.context_tokens ? formatContext(q.context_tokens) : '–'}</td>
              <td className={td}>{q.placement ? t(`desktop.models.placement.${q.placement}`) : q.blocked_by ? t(`desktop.models.blocked.${q.blocked_by}`) : '–'}</td>
              <td className={td}>{q.est_tokens_per_s ? `~${Math.round(q.est_tokens_per_s)} t/s` : '–'}</td>
              <td className="py-2 text-right">{action(q)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
