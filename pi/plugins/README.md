# pi/plugins

Plugins included in the app, in the Claude plugin format: `.claude-plugin/plugin.json` plus
`skills/<name>/SKILL.md` (and later `.mcp.json`). Today there is one, `aion/`, with a few skills
suited to the desktop app (long documents, charts, searching files).

Rules (they replace the old `pi/skills/README.md`):

- Skills are written from scratch, in the Agent Skills format (one folder with a `SKILL.md` per skill).
- The skills in `config_proprietary/` of AION_Agents cannot be redistributed and must never be copied here.
- Use only the tools pi already has (`read`, `grep`, `find`, `bash`), and no dependency that has to be installed.
- Every file here is embedded in the app by `src-tauri/src/plugins_builtin.rs`; a test fails if a file is
  added or removed here without updating its table.
