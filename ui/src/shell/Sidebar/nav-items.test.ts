/** Tests of the sidebar navigation entries: the fixed Models link and the flag-gated web links. */
import { describe, expect, it } from 'vitest'
import { features, type ShellFeatures } from '@/shell/features'
import { sidebarNavItems } from './nav-items'

describe('sidebarNavItems', () => {
  /** Scenario: this build ships with every optional section off, so only Models is listed (Settings is in the profile menu). */
  it('lists only Models with the shipped flags', () => {
    expect(sidebarNavItems(features).map((i) => i.href)).toEqual(['/models'])
  })

  /** Scenario: flipping a flag reveals its link after Models, in the web sidebar's order. */
  it('lists the enabled sections in order', () => {
    const all: ShellFeatures = { integrations: true, schedules: true, profiles: true, projects: true }
    expect(sidebarNavItems(all).map((i) => i.href)).toEqual(['/models', '/integrations', '/schedules', '/profiles', '/projects'])
    expect(sidebarNavItems({ ...features, projects: true }).map((i) => i.section)).toEqual(['models', 'projects'])
  })
})
