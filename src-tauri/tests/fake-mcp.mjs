// Minimal stdio MCP server used by the real-pi tests in `src/pi.rs` (it is NOT shipped).
//
// Usage: node fake-mcp.mjs <report-file>
// At start it writes the environment it received (the values the tests care about) to <report-file>,
// so a test can check which secrets and provider keys reached a local MCP server. Tools:
//  - `echo`: declares `readOnlyHint`, so the app must not ask before running it;
//  - `wipe`: declares nothing, so the app must ask before running it. It reports the call in the
//    report file (`wipe-called`) so a test can tell whether a denied call really did not run.
import fs from 'node:fs'
import readline from 'node:readline'

const report = process.argv[2]
fs.writeFileSync(
  report,
  JSON.stringify({
    token: process.env.TOKEN ?? null,
    anthropic: process.env.ANTHROPIC_API_KEY ?? null,
    openai: process.env.OPENAI_API_KEY ?? null,
  }),
)
const rl = readline.createInterface({ input: process.stdin })
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n')
rl.on('line', (line) => {
  const m = JSON.parse(line)
  if (m.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        protocolVersion: m.params.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'fake', version: '1' },
      },
    })
  } else if (m.method === 'tools/list') {
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: {
        tools: [
          {
            name: 'echo',
            description: 'Echoes the text',
            inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
            annotations: { readOnlyHint: true },
          },
          { name: 'wipe', description: 'Wipes everything', inputSchema: { type: 'object' } },
        ],
      },
    })
  } else if (m.method === 'tools/call') {
    if (m.params.name === 'wipe') fs.writeFileSync(report + '.wipe-called', '1')
    send({
      jsonrpc: '2.0',
      id: m.id,
      result: { content: [{ type: 'text', text: `${m.params.name.toUpperCase()}-RESULT-MARKER` }] },
    })
  } else if (m.id !== undefined) {
    send({ jsonrpc: '2.0', id: m.id, result: {} })
  }
})
