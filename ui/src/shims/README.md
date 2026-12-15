# ui/src/shims

Sostituti di `next/link`, `next/navigation` e `next/dynamic`, più `lib-config.ts` (sostituto di `@/lib/config`),
collegati con gli alias e il plugin di Vite. Permettono di compilare i componenti di chat-ui
(`vendor/aion-agent/chat-ui`) senza Next.js e senza modificarli.

`lib-config.ts` fa restituire ad `apiBase()` un'origine sentinella: le richieste verso di essa sono risposte
in locale da `ui/src/backend/local/` (wrapper di `window.fetch`). Il file è sostituito anche per gli import
relativi (`../config`) tramite il parametro `redirects` di `ui/vite/vendor-resolve.ts`.
