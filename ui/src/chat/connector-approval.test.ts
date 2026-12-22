/** Tests of the option layout of the approval card. */
import { describe, expect, it } from 'vitest'

import { splitChoices } from './connector-approval'

const choice = (value: string) => ({ value, label: value.toLowerCase() })

describe('splitChoices', () => {
  /** Scenario: Google offers one-time and lasting approvals: only the one-time one is the main button. */
  it('keeps lasting approvals apart from "allow once"', () => {
    const { deny, once, lasting } = splitChoices(['ALLOW_ONCE', 'ALLOW_AUDIENCE_ALWAYS', 'ALLOW_TOOL_ALWAYS', 'DENY_ONCE'].map(choice))
    expect([deny?.value, once?.value]).toEqual(['DENY_ONCE', 'ALLOW_ONCE'])
    expect(lasting.map((c) => c.value)).toEqual(['ALLOW_AUDIENCE_ALWAYS', 'ALLOW_TOOL_ALWAYS'])
  })

  /** Scenario: a value this version does not know must not become the main button. */
  it('puts unknown options in the menu', () => {
    const { once, lasting } = splitChoices([choice('ALLOW_FOR_A_WEEK'), choice('DENY_ONCE')])
    expect(once).toBeUndefined()
    expect(lasting).toHaveLength(1)
  })
})
