# pi/plugins

Plugins included in the app, in the Claude plugin format: `.claude-plugin/plugin.json` plus
`skills/<name>/SKILL.md` and `.mcp.json`:

- `aion/`: a few skills suited to the desktop app (`docx`, `xlsx` and `pptx` for Office files, long documents,
  charts, searching files, the agent browser)
  and one MCP server, `browser`.
- `aion-gmail/` and `aion-microsoft-365/`: the user's mailbox and work account, through an OAuth app created by the
  user's company. The shell signs in and adds the address or the token to the server's config
  (`src-tauri/src/connectors/`). The default permissions and, for Microsoft, the server's command are
  `userConfig` fields (`scopes`, `command`) of `plugin.json`: the user can change them on the plugin's page. For
  Microsoft they repeat `.mcp.json` (a Rust test compares the two): to update the server's version change both.

`browser` is the agent browser. Its tools are served by the shell itself over MCP (HTTP on
`127.0.0.1`, `src-tauri/src/browser/mcp.rs`): the URL in `.mcp.json` is a placeholder that the shell
replaces with the real port and a per-run token when pi asks for the agent's servers. `exposure:
direct` declares the tools to the model like built-in ones (`mcp__browser__<tool>`: built-in servers keep their bare name, while installed plugins get
`mcp__plugin_<plugin>_<server>__<tool>`, as in Claude Code);
`timeout` (ms) is long because a sign-in handed to the user keeps the call open. The skill
`skills/browser/` teaches the model how to use them.

Rules (they replace the old `pi/skills/README.md`):

- Skills are written from scratch, in the Agent Skills format (one folder with a `SKILL.md` per skill).
- The skills in `config_proprietary/` of AION_Agents cannot be redistributed and must never be copied here.
- Use only the tools pi already has (`read`, `grep`, `find`, `bash`), and no dependency that has to be installed.
- Every file here is embedded in the app by `src-tauri/src/plugins_builtin.rs`; a test fails if a file is
  added or removed here without updating its table.
