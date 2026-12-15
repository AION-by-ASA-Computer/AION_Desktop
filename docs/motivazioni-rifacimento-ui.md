# Perché abbiamo rifatto la UI da zero

> Documento di decisione (ADR). Spiega **perché** la UI desktop è stata ricostruita invece di
> continuare a compilare in place la chat-ui del vendor. Il **come** (fasi, architettura target,
> verifiche) sta in `PLAN.md`; il **cosa si porta** sta in `ui-port-manifest.md`.
>
> Stato: decisione presa. Ribalta la riga "Pagina di chat" della tabella delle decisioni di
> `architettura.md`, che resta com'è finché la Fase 7 del piano non la aggiorna.

## 1. Contesto: com'era la UI prima

La prima versione della UI desktop **non aveva una UI propria**: compilava direttamente i
componenti di `vendor/aion-agent/chat-ui` (la web app di AION, repository pubblico
AION_Agents, versione fissata). Per farli funzionare dentro Tauri servivano tre strati di
adattamento, tutti in `ui/` (oggi spostati in `ui/legacy/`, solo come riferimento):

| Strato | Cosa faceva | Dove |
| --- | --- | --- |
| Alias verso il vendor | `@/` puntava alla cartella del vendor; un plugin Vite (`vendorResolve`) risolveva gli import | `ui/vite/vendor-resolve.ts` |
| Shim di Next.js | Il vendor è una app Next: `next/link`, `next/navigation`, `next/dynamic`, ecc. erano sostituiti da finti moduli | `ui/src/shims/` |
| Backend HTTP finto nella WebView | Un wrapper di `window.fetch` intercettava le richieste verso un'origine "sentinella" e rispondeva con una tabella di circa 15 route, costruite sopra pi e su un indice in memoria | `ui/src/backend/local/` |

La scelta originale (documentata in `architettura.md`) era sensata: niente copie del vendor,
quindi gli aggiornamenti upstream sarebbero arrivati "gratis", e il client HTTP del vendor
(`lib/api/*`) sarebbe rimasto intatto. Funzionava come prototipo. I problemi sono emersi
quando abbiamo guardato cosa stavamo davvero compilando e mantenendo.

## 2. I motivi della decisione

### 2.1 Troppo codice che al desktop non serve

Il grafo di import di `ChatWorkspace` (il componente principale della chat) tirava dentro
**146 file e circa 45.800 righe** (misura fatta al momento della decisione). Gran parte è
funzionalità della versione web che nel desktop non esiste o non esisterà:

- ricerca, memorie (utente, progetto, query), Deep Research, prompt debug;
- plan-execution, che dipende da eventi che pi non emette;
- login, auth, `BrandingSync`, chiavi API, integrazioni, admin;
- 9.585 righe di file di traduzione (i locale) con chiavi di cui il desktop usa una frazione.

Compilare in place significava pagare questo codice in tutto: dimensione del bundle, RAM
della WebView (obiettivo indicativo <250 MB totali, vedi "Leggerezza" in `architettura.md`), tempo di build, superficie
di bug e di sicurezza. Non esiste un modo pulito di "togliere" parti di un grafo che il vendor
importa in modo trasversale senza modificare il vendor, cosa che ci è vietata.

### 2.2 Il server finto nella WebView era rumore puro

Per far funzionare il client HTTP del vendor avevamo costruito, dentro la WebView, un finto
server:

1. pi emette eventi → `translate.ts` li converte in chunk;
2. `chatStream.ts` **serializzava i chunk come SSE** dentro una `Response` fabbricata;
3. il vendor (`consumeChatStream`) **riparsava** quello stream SSE per ricostruire gli stessi
   chunk.

Serializzare e deserializzare un flusso che nasce già come oggetti in memoria nello stesso
processo non produce valore: aggiunge latenza, codice, casi limite (chiusura dello stream,
errori, riconnessione) e rende i test più difficili. Inoltre ogni funzione del vendor che il
desktop non può servire richiedeva comunque una route che risponde "non disponibile" (404
JSON) o uno stub. Si mantenevano route per cose che nessuno usa solo per non rompere gli
import.

### 2.3 Superficie API enorme rispetto a quella usata

`ChatWorkspace.tsx` da solo è un file da **6.662 righe** e richiede circa **93 export in 9
moduli `@/lib/api`**, più 6 `fetch` dirette e manipolazioni di `pushState`. Il manifest di
porting mostra che la superficie realmente usata dai file che servono è molto più piccola e
ben delimitata (`lib/api/aion.ts`, `projects.ts`, `user-preferences.ts`): solo quelle
funzioni vanno implementate. Prima l'interfaccia verso il backend era "tutto ciò che il
vendor potrebbe chiamare"; ora è "tutto ciò che il desktop chiama davvero", espressa come
porti tipizzati in `ui/src/data/`.

### 2.4 Due componenti monolitici ingestibili

- `ChatWorkspace` (6.662 righe) concentra stato, effetti, stream, composer, dock e storia in
  un solo componente con decine di `useCallback`.
- `ThreadSidebar` (2.129 righe) fa lo stesso per la sidebar.

Nel vendor sono accettabili perché cambiano insieme al resto della web app. Per noi sono un
problema: ogni modifica specifica del desktop (integrazione con pi, persistenza locale,
dock ridotto) richiederebbe di toccare file enormi che non possiamo modificare nel vendor.
Rifacendo la UI possiamo **spezzarli per estrazione incrementale** (`ChatView`,
`useConversation`, `useChatTurn`, `useComposerState`, `useDockState`, `Composer`,
`MessageList`, ecc.; `Sidebar`, `SidebarSection`, `ConversationRow`, `FolderRow`, …) e
condividere lo stato con contesti piccoli, non con un componente unico.

### 2.5 I vincoli del repository pubblico rendevano ogni adattamento fragile

Il vincolo "il repository pubblico è in sola lettura" (CLAUDE.md, `architettura.md`) ci
costringeva a risolvere ogni incompatibilità **a valle**, con shim e interceptor. Il risultato
era una pila di workaround che dipendevano dai dettagli interni del vendor (nomi di route,
formato degli eventi SSE, struttura degli export). Un cambiamento upstream, anche banale,
poteva rompere un adattamento in modo non evidente. Possedere il codice della UI elimina
questa dipendenza implicita: il confine con il vendor diventa esplicito e controllato (il
manifest), non nascosto in un wrapper di `fetch`.

### 2.6 Estensibilità: il desktop ha esigenze che il web non ha

Il desktop ha un backend diverso (pi in locale via IPC, shell Tauri, SQLite, file locali) e
una roadmap diversa (dock con soli pannelli supportati da pi, utente locale fisso,
persistenza locale, futuro supporto a progetti e automazioni dietro feature flag). Una UI
modellata sui porti `chat`, `conversations`, `folders`, `models`, `profiles`, `files`,
`sideThreads`, `identity` permette di cambiare l'implementazione (da memoria a SQLite via
IPC) **senza toccare i componenti**, cosa impossibile finché la UI parlava HTTP verso un
server inesistente.

## 3. Cosa abbiamo deciso

**Rifare la UI da zero copiando solo ciò che serve**, mantenendo lo stesso aspetto (sidebar
sinistra, dock destro, chat) e **senza** riscrivere chiamate API e rotte inutili.

Scelte concrete:

- Albero `ui/src/` autonomo, alias unico `@/` → `ui/src/`; spariscono `vendor-resolve.ts`,
  `ui/src/shims/*`, `ui/src/backend/local/*` e le `define` `NEXT_PUBLIC_*`.
- Nessun fetch interceptor: `useChatTurn` consuma un `AsyncIterable<ChatChunk>` prodotto
  direttamente dall'adapter pi, senza SSE intermedio.
- `lib/sse/*` (reducer e tipi del flusso) si copia **invariato**: è puro ed è il contratto con
  i componenti di rendering.
- Router History-API proprio (`Link`, `useRouter`, `usePathname`, `useSearchParams`) al posto
  degli shim `next/*`; `React.lazy` al posto di `next/dynamic`.
- Locale solo it/en, potati alle chiavi realmente usate.
- Il vecchio codice resta in `ui/legacy/` come riferimento (fuori da tsconfig/vite) fino alla
  Fase 7.
- Fuori dal perimetro per sempre: WhatsApp/Telegram, admin UI, login/auth, branding, API
  keys, integrazioni.

## 4. Alternative scartate

| Alternativa | Perché no |
| --- | --- |
| **Continuare con il vendor in place** (stato precedente) | Motivi 2.1–2.5: troppo codice, server finto, superficie API enorme, componenti monolitici, workaround fragili |
| **Una "pagina di chat" propria composta dai componenti piccoli del vendor** (prima ipotesi di `architettura.md`) | Obbligava comunque a copiare composer, bolla e lista messaggi, ma senza un piano di porting: copie sparse, non tracciate, che non seguono il vendor e senza un confine chiaro |
| **Modificare/patchare il vendor** | Vietato dal vincolo "il pubblico non si tocca"; le patch sono solo ultima risorsa |
| **UI completamente nuova con aspetto diverso** | Non necessario: il costo è nell'architettura, non nell'aspetto; mantenere lo stesso aspetto riduce il rischio e il lavoro di design |

## 5. Costi accettati e come li mitighiamo

| Costo | Mitigazione |
| --- | --- |
| **Divergenza dal vendor**: le copie non ricevono più gli aggiornamenti upstream | Manifest di porting generato da `ui/scripts/port-closure.mjs` (`ui-port-manifest.md`): per ogni file disposizione (`identical` / `prune` / `rewrite` / `drop`), motivo e commit sorgente (`c860fcd`). Permette un `git diff` mirato file per file contro una versione futura del vendor |
| **Parità visiva** ("stessa UI") difficile da giudicare a occhio | Screenshot di baseline della UI attuale (chat vuota, con tool/ragionamento/approvazione, sidebar con cartelle, ogni tab del dock, light/dark, mobile/desktop) come riferimento oggettivo |
| **Rischio di rotture nel porting** dei file più grandi | `ChatWorkspace` e `ThreadSidebar` si portano per **estrazione incrementale**, mai con riscrittura totale; ogni passo con la chat funzionante |
| **Licenze** | Apache-2.0 consente la copia: ogni file copiato porta in testa l'attribuzione AION_Agents e il commit sorgente; verifica di `NOTICE`. Nulla da `config_proprietary/` o da altro escluso dal CLAUDE.md |
| **Fase di transizione** con due codebase | `ui/legacy/` è fuori dalla build e viene eliminata in Fase 7, insieme a shim, `backend/local` e dipendenze non più usate |

## 6. Risultati attesi (e come li misuriamo)

| Obiettivo | Misura |
| --- | --- |
| Meno codice | Manifest: grafo originale 146 file / ~45,8k righe (al momento della decisione); stima dopo la potatura 25–30k righe, da confermare. Il manifest attuale conta 112 file da portare (36.220 righe nel vendor, prima della potatura), 23 scartati |
| Nessun "rumore" | Nessun `fetch(` verso origini sentinella, nessun import da `vendor/` o `next/*` (grep in CI), nessuna funzione di `data/*` senza chiamante |
| Peso e RAM | JS iniziale e RAM della WebView misurati a fine progetto (obiettivo <250 MB totali) e confrontati con la build precedente |
| Qualità | `pnpm --filter ui lint`, `build` e `test` (reducer, translate, adapter, store) a ogni fase; prova reale con `pnpm tauri dev` e pi |

## 7. Rischi residui

- **Piano / Side thread / Sub-agent** dipendono da eventi (`orchestration_plan_pending`,
  sub-conversazioni) che il traduttore di pi oggi non emette. Si verifica con registrazioni
  reali; se mancano, il tab resta fuori dalla v1 (non si portano stub).
- **Parità visiva** garantita solo fino al commit sorgente `c860fcd` del vendor.
- **Dimensione del porting**: la stima di righe dopo la potatura va confermata col manifest.

## 8. Cosa va aggiornato a cutover completato (Fase 7)

- `architettura.md`: decisione "Pagina di chat", sezioni "Frontend desktop" e
  "Organizzazione del repository".
- `CLAUDE.md`: il vincolo "adattamenti in `ui/src/shims/` e `ui/src/backend/`" non vale più;
  il vendor resta in sola lettura come riferimento, ma la UI vive in `ui/src/`.
- `README.md` e i `README` in `ui/src/*/`.

## Riferimenti

- `PLAN.md`: fasi, architettura target, superficie dati, verifica end-to-end.
- `ui-port-manifest.md`: disposizione per file e superficie API realmente usata.
- `architettura.md`: decisione originale (riga "Pagina di chat") e vincoli di progetto.
- `piano-fase-5-dock.md`, `ui-dock-feasibility.md`: dettaglio del dock destro.
- Commit `f9e808c`: avvio del rifacimento (manifest, spostamento in `ui/legacy/`, fondamenta).
