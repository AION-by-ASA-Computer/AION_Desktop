# pi/extensions

Estensioni TypeScript di AION caricate da pi con `--extension`: `aion-permissions`, `aion-prompt`, `aion-files`,
`run_skill_script`, `aion-memory`, `aion-learning`, `aion-project`, `aion-browser`.

Presenti oggi:
- `aion-browser/`: tool del browser dell'agente (lettura e azioni sulla pagina, con le regole e le conferme decise
  dalla shell). Li inoltra alla shell sulla named pipe
  del bridge (`src-tauri/src/browser/bridge.rs`). La shell la carica con `--extension` e ne elenca i tool in
  `--tools` (`src-tauri/src/pi.rs`).

Stato: esistono `aion-permissions`, `aion-prompt`, `aion-plugins` e `aion-mcp`.

- `aion-permissions` controlla ogni chiamata di un tool (`tool_call`). Non contiene regole: chiede a
  `src-tauri/src/permissions/` sul canale privato `ctx.ui.input("aion-permissions:<nonce>")`, mostra all'utente la
  domanda quando serve e riporta la risposta. Se qualcosa va storto blocca il tool. Toglie inoltre le chiavi dei provider
  dall'ambiente di `bash`. Gli handler di `session_start` non devono aspettare la shell: pi legge stdin solo dopo. Vedi
  `docs/architettura.md`, «Permessi dell'agente».
- `aion-prompt` aggiunge al prompt di sistema le istruzioni dell'agente della chat e, se ce ne sono, l'elenco delle
  cartelle che l'utente le ha allegato (sezione `attached_folders`). La shell la include nell'app (`include_str!` in
  `src-tauri/src/pi.rs`), la scrive in `<dati app>/pi/aion/` all'avvio di pi e le passa i file da leggere con
  `AION_AGENT_PROMPT_FILE` e `AION_ATTACHED_FOLDERS_FILE`.
- `aion-plugins` sostituisce a ogni turno le skill di pi con quelle dei plugin attivi per l'agente della chat, lette da
  `active-plugins.json` (`AION_ACTIVE_PLUGINS_FILE`, scritto da `profile_activate`). pi parte con `--no-skills`, così le
  skill dell'utente in `~/.agents/skills` non entrano nell'app.
- `aion-mcp` porta i server MCP dei plugin. pi parte con `--no-mcp`; l'estensione avvia il codice MCP di pi con `loadConfig`
  vuoto e un archivio `credentials` che scrive i token OAuth nel portachiavi. A ogni messaggio chiede alla shell i server
  attivi dell'agente (canale privato `ctx.ui.input("aion-mcp:<nonce>")`, intercettato da `src-tauri/src/mcp_bridge.rs` e
  mai inoltrato alla WebView) ed espone il comando
  `/aion-mcp` che la pagina Plugin usa per provare un server o accedere. Senza `AION_MCP_NONCE` non fa nulla. Vedi
  `docs/architettura.md`, «Server MCP dei plugin».

Le altre sono previste.

pi non si modifica: tutto ciò che serve si fa qui o con la configurazione.
