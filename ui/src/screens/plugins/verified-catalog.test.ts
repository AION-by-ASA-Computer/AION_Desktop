/** Tests of the rule that moves a connector from "Verified" to "Installed" in the gallery. */
import { describe, expect, it } from 'vitest'

import { MICROSOFT_PLUGIN_ID } from '@/data/plugins'
import type { AgentProfile } from '@/domain/entities'
import { verifiedInUse, verifiedOf } from './verified-catalog'

/** An agent with only the field the rule reads. */
const agent = (plugins: AgentProfile['plugins']) => ({ plugins }) as AgentProfile

describe('verifiedInUse', () => {
  const microsoft = verifiedOf(MICROSOFT_PLUGIN_ID)!
  const on = agent({ [MICROSOFT_PLUGIN_ID]: { enabled: true } } as unknown as AgentProfile['plugins'])
  const ready = new Set([MICROSOFT_PLUGIN_ID])

  /** Scenario: both conditions are needed: the company app filled in and an agent that has the plugin on. */
  it('needs the settings and an agent', () => {
    expect(verifiedInUse(microsoft, ready, [on])).toBe(true)
    expect(verifiedInUse(microsoft, new Set(), [on])).toBe(false)
    expect(verifiedInUse(microsoft, ready, [])).toBe(false)
  })
})
