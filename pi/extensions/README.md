# pi/extensions

Estensioni TypeScript di AION caricate da pi con `--extension`: `aion-permissions`, `aion-prompt`, `aion-files`,
`run_skill_script`, `aion-memory`, `aion-learning`, `aion-project`, `aion-browser`.

Presenti oggi:
- `aion-browser/`: tool del browser dell'agente (lettura e azioni sulla pagina, con le regole e le conferme decise
  dalla shell). Li inoltra alla shell sulla named pipe
  del bridge (`src-tauri/src/browser/bridge.rs`). La shell la carica con `--extension` e ne elenca i tool in
  `--tools` (`src-tauri/src/pi.rs`).
pi non si modifica: tutto ciò che serve si fa qui o con la configurazione.
