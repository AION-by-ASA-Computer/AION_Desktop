# pi/extensions

Estensioni TypeScript di AION caricate da pi con `--extension`: `aion-permissions`, `aion-prompt`, `aion-files`,
`run_skill_script`, `aion-memory`, `aion-learning`, `aion-project`.

Stato: esistono `aion-prompt` e `aion-plugins`.

- `aion-prompt` aggiunge al prompt di sistema le istruzioni dell'agente della chat. La shell la include nell'app
  (`include_str!` in `src-tauri/src/pi.rs`), la scrive in `<dati app>/pi/aion/` all'avvio di pi e le passa il file da
  leggere con `AION_AGENT_PROMPT_FILE`.
- `aion-plugins` sostituisce a ogni turno le skill di pi con quelle dei plugin attivi per l'agente della chat, lette da
  `active-plugins.json` (`AION_ACTIVE_PLUGINS_FILE`, scritto da `profile_activate`). pi parte con `--no-skills`, così le
  skill dell'utente in `~/.agents/skills` non entrano nell'app. In seguito registrerà anche i server MCP dei plugin.

Le altre sono previste.

pi non si modifica: tutto ciò che serve si fa qui o con la configurazione.
