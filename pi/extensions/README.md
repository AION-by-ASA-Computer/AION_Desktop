# pi/extensions

Estensioni TypeScript di AION caricate da pi con `--extension`: `aion-permissions`, `aion-prompt`, `aion-files`,
`run_skill_script`, `aion-memory`, `aion-learning`, `aion-project`.

Stato: per ora esiste solo `aion-prompt`, che aggiunge al prompt di sistema le istruzioni dell'agente della chat.
La shell la include nell'app (`include_str!` in `src-tauri/src/pi.rs`), la scrive in `<dati app>/pi/aion/` all'avvio di pi e
le passa il file da leggere con `AION_AGENT_PROMPT_FILE`. Le altre sono previste.

pi non si modifica: tutto ciò che serve si fa qui o con la configurazione.
