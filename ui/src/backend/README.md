# ui/src/backend

Adattatore che espone le stesse funzioni di `@/lib/api/*` di chat-ui.
Nello spazio personale parla con pi tramite l'IPC di Tauri e traduce gli eventi RPC di pi negli eventi di `lib/sse/reducer.ts`.
Nello spazio Azienda passa al client originale, con le chiamate HTTP fatte dalla shell.
