/** Tests of the sidebar navigation entries: the flag-gated web links. */
import { describe, expect, it } from 'vitest'
import { features, type ShellFeatures } from '@/shell/features'
import { sidebarNavItems } from './nav-items'

describe('sidebarNavItems', () => {
  /** Scenario: this build ships Agents, Plugins, Automations and Projects among the optional sections, Agents first (Settings, with the models, is in the profile menu). */
  it('lists Agents, Plugins, Automations and Projects with the shipped flags', () => {
    expect(sidebarNavItems(features).map((i) => i.href)).toEqual(['/profiles', '/plugins', '/schedules', '/projects'])
  })

  /** Scenario: flipping a flag reveals its link; Agents stays first, the others keep the web sidebar's order. */
  it('lists the enabled sections in order', () => {
    const all: ShellFeatures = { integrations: true, schedules: true, profiles: true, plugins: true, projects: true }
    expect(sidebarNavItems(all).map((i) => i.href)).toEqual(['/profiles', '/plugins', '/integrations', '/schedules', '/projects'])
    expect(sidebarNavItems({ ...features, profiles: false }).map((i) => i.section)).toEqual(['plugins', 'schedules', 'projects'])
  })
})
