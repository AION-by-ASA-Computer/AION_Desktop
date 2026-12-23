/**
 * "Animation while it works" section of the AION plugin's page: how much the frame around the agent browser moves.
 *
 * Role: the browser belongs to this plugin, so its one preference is here, next to its server. Saved at once, on this
 * computer only (`dock/browser/frame-effect.ts`). Used by: `PluginReader.tsx`.
 */
import { FRAME_EFFECTS, setFrameEffect, useFrameEffect } from '@/dock/browser/frame-effect'
import { useT } from '@/i18n/use-t'
import { ReaderSection } from './reader-parts'

export function BrowserEffect() {
  const t = useT()
  const current = useFrameEffect()
  return (
    <ReaderSection title={t('desktop.plugins.browserEffect.title')} lead={t('desktop.plugins.browserEffect.lead')}>
      <div role="radiogroup" aria-label={t('desktop.plugins.browserEffect.title')} className="grid gap-3 @[820px]:grid-cols-3">
        {FRAME_EFFECTS.map((effect) => (
          <label key={effect} className="pl-choice">
            <input type="radio" name="browser-effect" value={effect} checked={current === effect} onChange={() => setFrameEffect(effect)} className="mt-0.5 h-4 w-4 shrink-0 accent-primary" />
            <span className="min-w-0">
              <span className="block text-[14px] font-semibold">{t(`desktop.plugins.browserEffect.${effect}`)}</span>
              <span className="mt-1 block max-w-[68ch] text-[13px] leading-normal text-muted-foreground">{t(`desktop.plugins.browserEffect.${effect}Hint`)}</span>
            </span>
          </label>
        ))}
      </div>
    </ReaderSection>
  )
}
