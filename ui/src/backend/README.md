# ui/src/backend

Il vendor chat-ui parla con il suo server solo tramite `fetch(apiBase() + path)`. Qui lo si fa funzionare senza server e senza modificarlo.

- `pi/`: client IPC verso pi (`client.ts`), funzioni della shell (`shell.ts`) e traduttore degli eventi RPC di pi negli eventi di `lib/sse/reducer.ts` (`translate.ts`).
- `local/`: il backend locale nella WebView. `install.ts` avvolge `window.fetch` e risponde alle richieste verso l'origine sentinella di `apiBase()`; `routes.ts` è la tabella delle route (profili, modelli di pi, turno di chat, conversazioni, approvazioni); `chatStream.ts` esegue un turno su pi e lo restituisce come stream SSE; `store.ts` è l'indice delle conversazioni (in memoria nella fase 0).

Per aggiungere una funzione del vendor si aggiunge una route in `local/routes.ts`: mai una modifica al vendor. Le route non elencate rispondono 404 JSON.
Nello spazio Azienda le chiamate passeranno al server AION remoto (fase successiva).
