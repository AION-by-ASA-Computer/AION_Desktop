# pi/extensions

Estensioni TypeScript di AION caricate da pi con `--extension`: `aion-permissions`, `aion-prompt`, `aion-files`,
`run_skill_script`, `aion-memory`, `aion-learning`, `aion-project`.

Il browser dell'agente non è un'estensione: è il server MCP `browser` del plugin `aion`
(`pi/plugins/aion/.mcp.json`), servito dalla shell (`src-tauri/src/browser/mcp.rs`) e avviato da `aion-mcp` come
ogni server dei plugin.

Stato: esistono `aion-permissions`, `aion-prompt`, `aion-plugins` e `aion-mcp`.

- `aion-permissions` controlla ogni chiamata di un tool (`tool_call`). Non contiene regole: chiede a
  `src-tauri/src/permissions/` sul canale privato `ctx.ui.input("aion-permissions:<nonce>")`, mostra all'utente la
  domanda quando serve e riporta la risposta. Se qualcosa va storto blocca il tool. Toglie inoltre le chiavi dei provider
  dall'ambiente di `bash`. Gli handler di `session_start` non devono aspettare la shell: pi legge stdin solo dopo. Vedi
  `docs/architettura.md`, «Permessi dell'agente».
- `aion-prompt` aggiunge al prompt di sistema le istruzioni dell'agente della chat e, se ce ne sono, l'elenco delle
  cartelle che l'utente le ha allegato (sezione `attached_folders`), il progetto e, in un thread, il passaggio da cui nasce (`side_thread`). La shell la include nell'app (`include_str!` in
  `src-tauri/src/pi.rs`), la scrive in `<dati app>/pi/aion/` all'avvio di pi e le passa i file da leggere con
  `AION_AGENT_PROMPT_FILE`, `AION_ATTACHED_FOLDERS_FILE`, `AION_ACTIVE_PROJECT_FILE` e `AION_ACTIVE_SIDE_THREAD_FILE`.
  I processi pi dei thread leggono copie proprie, in `<dati app>/pi/aion-side/<n>/`.
- `aion-plugins` sostituisce a ogni turno le skill di pi con quelle dei plugin attivi per l'agente della chat, lette da
  `active-plugins.json` (`AION_ACTIVE_PLUGINS_FILE`, scritto da `profile_activate`). pi parte con `--no-skills`, così le
  skill dell'utente in `~/.agents/skills` non entrano nell'app.
- `aion-mcp` porta i server MCP dei plugin. pi parte con `--no-mcp`; l'estensione avvia il codice MCP di pi con `loadConfig`
  vuoto e un archivio `credentials` che scrive i token OAuth nel portachiavi. A ogni messaggio chiede alla shell i server
  attivi dell'agente (canale privato `ctx.ui.input("aion-mcp:<nonce>")`, intercettato da `src-tauri/src/mcp_bridge.rs` e
  mai inoltrato alla WebView) ed espone il comando
  `/aion-mcp` che la pagina Plugin usa per provare un server o accedere. Senza `AION_MCP_NONCE` non fa nulla. Più processi pi
  condividono i token salvati, quindi ne rinnova uno solo sotto lucchetto (`aion-mcp-lock.ts`, testato in
  `ui/src/pi-extensions/`). Vedi
  `docs/architettura.md`, «Server MCP dei plugin».

- `aion-plan` è la modalità Piano: derivata dall'esempio MIT `plan-mode` di pi, con `aion-plan-utils.ts` per la logica
  pura (testata in `ui/src/pi-extensions/`). Il comando `/aion-plan` (`mode normal|plan`, `update <json>`,
  `execute <json>`, `discard`, tutti idempotenti) la comanda dalla UI. In plan mode blocca in `tool_call` (senza
  `setActiveTools`, per non perdere `mcp__*`) `edit`/`write`, i tool senza `readOnlyHint` e i comandi bash fuori
  dall'allowlist. Ammette solo un'esplorazione breve: al massimo `PLAN_EXPLORATION_BUDGET` (6) chiamate browser/MCP/bash
  per richiesta, poi blocca e chiede di presentare il piano. Pubblica il piano con `ctx.ui.setWidget("aion-plan", [json])`; il contratto JSON è nell'intestazione
  del file. Va caricata prima di `aion-permissions`. Registra anche il tool `plan_step_done({ step })`: durante
  l'esecuzione l'agente lo chiama dopo ogni passo e la barra del dock avanza (i tag `[DONE:n]` nel testo restano come
  fallback). Il tool è in `PI_TOOLS` (`pi.rs`) e in `ALWAYS_ALLOWED` del gate dei permessi.

- `aion-charts` registra il tool `render_chart` (grafici inline nella chat: line, area, bar, pie, scatter). Valida e
  normalizza i dati (`aion-charts-utils.ts`, testato in `ui/src/pi-extensions/`) e li restituisce in `details.chart`;
  `translate.ts` li trasforma nell'evento `chart` e `ChartBlock` li disegna. Il tool è in `PI_TOOLS` e in `ALWAYS_ALLOWED`.

- `aion-ask` registra il tool `ask_user`: l'agente fa domande con opzioni e testo libero e prosegue nello stesso turno.
  Con l'app nel tray non mostra nulla e l'agente decide da solo (evento `aion-ask:presence`, risponde `aion-permissions`).
  Contratto, timeout (300 s) e limite morbido (4 domande per richiesta) sono in `aion-ask-utils.ts`, testato in
  `ui/src/pi-extensions/`. In modalità Piano le domande passano ad `aion-plan` (evento `aion-ask:questions`), che le
  pubblica con il piano; con `AION_UNATTENDED=1` (automazioni) il tool non viene registrato.

- `aion-context` pubblica quanto è pieno il contesto del modello e cosa lo riempie (widget `aion-context`), per
  l'indicatore accanto al pulsante di invio. Osserva soltanto: non cambia ciò che pi manda. Il totale è quello di pi, la
  suddivisione è stimata dalla lunghezza dei testi (`aion-context-utils.ts`, testato in `ui/src/pi-extensions/`).
  `COMPACTION_RESERVE` ripete il valore predefinito di pi: va aggiornato se l'app imposta `compaction.reserveTokens`.

Le altre sono previste.

pi non si modifica: tutto ciò che serve si fa qui o con la configurazione.
