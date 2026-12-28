/**
 * Round swatches to choose the colour of an agent, a project or an automation.
 *
 * Role: one radio group for every editor, so the nine colours look and behave the same everywhere. It shows the current
 * colour and reports a pick; the stored value is a short id (`AGENT_COLORS`), never CSS.
 * Used by: `EditorSteps` (agents), and through `ColorField` by `ScheduleJobDialog`, `NewProjectDialog` and
 * `ProjectSettingsDialog`.
 */
import { Check } from 'lucide-react'
import { useId } from 'react'

import { AGENT_COLORS, type AgentColor } from '@/data/profiles'
import { useT } from '@/i18n/use-t'
import { colorStyle } from '@/screens/agents/agent-look'
import { arrowKeys } from './radio-keys'
import './styles'

interface ColorPickerProps {
  value: AgentColor
  onChange: (color: AgentColor) => void
}

/** @param labelledBy id of the visible label; @param row all in one line instead of three columns */
export function ColorPicker({ value, onChange, labelledBy, row = false }: ColorPickerProps & { labelledBy: string; row?: boolean }) {
  const t = useT()
  return (
    <div className={`ag-sws${row ? ' po-sws' : ''}`} role="radiogroup" aria-labelledby={labelledBy} onKeyDown={arrowKeys}>
      {AGENT_COLORS.map((c) => (
        <button
          key={c}
          type="button"
          role="radio"
          aria-checked={value === c}
          tabIndex={value === c ? 0 : -1}
          aria-label={t(`desktop.agents.colors.${c}`)}
          title={t(`desktop.agents.colors.${c}`)}
          style={colorStyle(c)}
          onClick={() => onChange(c)}
        >
          <Check aria-hidden />
        </button>
      ))}
    </div>
  )
}

/** The picker as a field of a form, with its label. */
export function ColorField(props: ColorPickerProps) {
  const t = useT()
  const id = useId()
  return (
    <div className="ag-f">
      <b id={id}>{t('desktop.agents.color')}</b>
      <ColorPicker {...props} labelledBy={id} row />
    </div>
  )
}
