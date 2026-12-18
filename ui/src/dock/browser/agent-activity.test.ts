/**
 * Tests of agent-activity.ts: which banner text each browser tool action shows in the panel.
 */
import { describe, expect, it } from 'vitest'

import { activityLabelKey } from './agent-activity'

describe('activityLabelKey', () => {
  /** Opening a page names the address; reading and each page action have their own text; looking (snapshot, tabs) and unknown actions are generic. */
  it('maps each tool action to its banner text', () => {
    expect(activityLabelKey('navigate')).toBe('browser.agent_navigate')
    expect(activityLabelKey('read')).toBe('browser.agent_read')
    expect(activityLabelKey('snapshot')).toBe('browser.agent_looking')
    expect(activityLabelKey('tabs')).toBe('browser.agent_looking')
    expect(activityLabelKey('click')).toBe('browser.agent_click')
    expect(activityLabelKey('press')).toBe('browser.agent_press')
    expect(activityLabelKey('wait')).toBe('browser.agent_wait')
    expect(activityLabelKey('something-new')).toBe('browser.agent_looking')
  })
})
