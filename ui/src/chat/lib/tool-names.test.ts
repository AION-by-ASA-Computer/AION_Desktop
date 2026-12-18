/** Tests of the readable tool names shown in the chat (`tool-names.ts`). */
import { describe, expect, it } from 'vitest'
import { parseMcpToolName, toolDisplayName } from './tool-names'

/** A fake translation that shows which key was asked for. */
const t = (key: string) => (key === 'browser.button' ? 'Browser' : `<${key}>`)

describe('toolDisplayName', () => {
  it('names the agent browser tools with their translated label', () => {
    expect(toolDisplayName('mcp__browser__navigate', t)).toBe('Browser · <browser.tools.navigate>')
  })

  it('also names the browser tools of chats saved with the old long server name', () => {
    expect(toolDisplayName('mcp__plugin_aion_browser__click', t)).toBe('Browser · <browser.tools.click>')
  })

  it('turns the tools of installed plugins into plain words', () => {
    expect(toolDisplayName('mcp__plugin_acme_db__run_query', t)).toBe('acme db · run query')
    expect(toolDisplayName('mcp__browser__unknown_tool', t)).toBe('browser · unknown tool')
  })

  it('labels the Plan Mode step tool with its translated name', () => {
    expect(toolDisplayName('plan_step_done', t)).toBe('<plan.tool.step_done>')
  })

  it('leaves pi tools and malformed names as they are', () => {
    expect(toolDisplayName('read', t)).toBe('read')
    expect(toolDisplayName('mcp__broken', t)).toBe('mcp__broken')
  })
})

describe('parseMcpToolName', () => {
  it('keeps a double underscore inside the tool part', () => {
    expect(parseMcpToolName('mcp__srv__a__b')).toEqual({ server: 'srv', tool: 'a__b' })
  })
})
