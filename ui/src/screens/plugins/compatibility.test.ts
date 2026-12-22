/**
 * Tests of `compatibility.ts`: the verdict shown on a catalog entry before installing, and the facts behind it.
 */
import { describe, expect, it } from 'vitest'

import type { McpServerInfo, PluginInfo } from '@/domain/entities'
import { compatibilityOf, programName } from './compatibility'

/** A plugin with the given parts and nothing else. */
const plugin = (parts: Partial<PluginInfo>): PluginInfo => ({
  id: 'p',
  name: 'p',
  version: '',
  description: '',
  origin: 'import',
  kind: 'plugin',
  skills: [],
  mcpServers: [],
  configFields: [],
  unsupported: [],
  hasScripts: false,
  ...parts,
})
const skill = { name: 's', title: 'S', description: 'd' }
const server = (s: Partial<McpServerInfo>): McpServerInfo => ({ name: 'srv', transport: 'http', target: 'https://h/mcp', ...s })
const field = (required: boolean) => ({ key: 'K', kind: 'string', title: 'K', description: '', required, default: null, sensitive: true })

describe('compatibilityOf', () => {
  // Skills alone, or a public remote server, work as soon as they are installed.
  it('is ready with skills or a callable server', () => {
    expect(compatibilityOf(plugin({ skills: [skill] })).verdict).toBe('ready')
    const remote = compatibilityOf(plugin({ mcpServers: [server({})] }))
    expect(remote.verdict).toBe('ready')
    expect(remote.remoteServers).toBe(1)
  })

  // A required value (token, key) needs setup; an optional one does not.
  it('needs setup only for required values', () => {
    expect(compatibilityOf(plugin({ skills: [skill], configFields: [field(true)] })).verdict).toBe('setup')
    expect(compatibilityOf(plugin({ skills: [skill], configFields: [field(false)] })).verdict).toBe('ready')
  })

  // A local server whose program is not installed names the program to install, once.
  it('lists missing programs by their product name', () => {
    const c = compatibilityOf(
      plugin({
        configFields: [field(true)],
        mcpServers: [server({ name: 'a', transport: 'stdio', missing: 'npx' }), server({ name: 'b', transport: 'stdio', missing: 'node' }), server({ name: 'c', transport: 'stdio', missing: 'uvx' })],
      }),
    )
    expect(c.verdict).toBe('programs')
    expect(c.programs).toEqual(['Node.js', 'uv'])
  })

  // Nothing usable: no skills and only servers AION cannot run.
  it('is unusable when nothing can run here', () => {
    const c = compatibilityOf(plugin({ mcpServers: [server({ name: 'sse', unsupported: 'unsupported_transport:sse' })], unsupported: ['agents'] }))
    expect(c.verdict).toBe('unusable')
    expect(c.unsupportedServers).toEqual(['sse'])
    expect(c.ignored).toEqual(['agents'])
  })
})

describe('programName', () => {
  // Known commands map to what the user installs; Windows suffixes are ignored; unknown ones stay as they are.
  it('maps commands to installable programs', () => {
    expect(programName('npx.cmd')).toBe('Node.js')
    expect(programName('docker')).toBe('Docker')
    expect(programName('toolbox')).toBe('toolbox')
  })
})
