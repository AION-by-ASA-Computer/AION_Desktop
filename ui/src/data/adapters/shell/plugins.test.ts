// @vitest-environment happy-dom
/**
 * Tests of the shell `plugins` adapter against a mocked Tauri IPC: they pin the argument shape of the
 * skill commands. Tauri rejects a call whose top-level keys do not match the Rust parameters
 * (`src-tauri/src/plugins/mod.rs`), and TypeScript cannot see that mismatch.
 */
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks'
import { afterEach, describe, expect, it } from 'vitest'
import { createShellPlugins } from './plugins'

afterEach(() => clearMocks())

/** Record every command the adapter invokes, answering null to all of them. */
function recordCalls(): { cmd: string; payload: unknown }[] {
  const calls: { cmd: string; payload: unknown }[] = []
  mockIPC((cmd, payload) => {
    calls.push({ cmd, payload })
    return null
  })
  return calls
}

const skill = { name: 'notes', description: 'Take notes', body: 'Do it.' }

describe('shell plugins', () => {
  /** Scenario: a new skill travels nested under `input`, the single parameter of `skill_create`. */
  it('creates a skill with its fields under input', async () => {
    const calls = recordCalls()
    await createShellPlugins().createSkill(skill)
    expect(calls).toEqual([{ cmd: 'skill_create', payload: { input: skill } }])
  })

  /** Scenario: the read command takes the plugin id and the skill name as two top-level keys. */
  it('reads a skill of any plugin by plugin id and name', async () => {
    const calls = recordCalls()
    await createShellPlugins().readSkill('acme', 'notes')
    expect(calls).toEqual([{ cmd: 'plugin_skill_get', payload: { pluginId: 'acme', name: 'notes' } }])
  })

  /** Scenario: saving targets the stored skill even if the form carries another name. */
  it('updates the named skill with its fields under input', async () => {
    const calls = recordCalls()
    await createShellPlugins().updateSkill('notes', { ...skill, name: 'renamed' })
    expect(calls).toEqual([{ cmd: 'skill_update', payload: { input: skill } }])
  })

  /** Scenario: configuration commands take the plugin id as `id`; values travel as one map under `values`. */
  it('reads and saves plugin configuration with the Rust parameter names', async () => {
    const calls = recordCalls()
    const port = createShellPlugins()
    await port.configGet('acme')
    await port.configSet('acme', { TOKEN: 'x', FOLDER: null })
    expect(calls).toEqual([
      { cmd: 'plugin_config_get', payload: { id: 'acme' } },
      { cmd: 'plugin_config_set', payload: { id: 'acme', values: { TOKEN: 'x', FOLDER: null } } },
    ])
  })

  /** Scenario: the user's own command names the plugin and the server; `null` asks for the original back. */
  it('sets and resets the command of a server with the Rust parameter names', async () => {
    const calls = recordCalls()
    const port = createShellPlugins()
    await port.setLaunch('acme', 'local', 'uvx mine')
    await port.setLaunch('acme', 'local', null)
    expect(calls).toEqual([
      { cmd: 'plugin_launch_set', payload: { id: 'acme', server: 'local', text: 'uvx mine' } },
      { cmd: 'plugin_launch_set', payload: { id: 'acme', server: 'local', text: null } },
    ])
  })

  /** Scenario: an MCP action names the action, the plugin and the server as three top-level keys; cancel has none. */
  it('runs and cancels MCP actions with the Rust parameter names', async () => {
    const calls = recordCalls()
    const port = createShellPlugins()
    await port.mcpAction('login', 'acme', 'fake')
    await port.mcpCancel()
    expect(calls).toEqual([
      { cmd: 'mcp_action', payload: { action: 'login', plugin: 'acme', server: 'fake' } },
      { cmd: 'mcp_cancel', payload: {} },
    ])
  })
})
