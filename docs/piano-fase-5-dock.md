# Piano di implementazione — Fase 5: dock destro

> Deriva da `PLAN.md` § "Fase 5 – Dock destro". Lettura obbligatoria prima di iniziare:
> `PLAN.md`, `docs/ui-dock-feasibility.md` (verifica fattibilità tab, esito Fase 2),
> `docs/ui-port-manifest.md` (disposizione file vendor), `docs/architettura.md`.
> Stato attuale: Fasi 0–4 completate (`git log`: "phase 4 part 2").

## 1. Punto di partenza (già verificato nel codice)

Esistente e riusabile così com'è:

| Pezzo | Stato |
| --- | --- |
| `ui/src/shell/AppShell.tsx` | Colonna dock desktop (resize con persistenza, animazioni) + drawer mobile già portati: lo slot `dock` è pronto, oggi vuoto. **Non tocarlo** se non per bug. |
| `ui/src/lib/layout/dock-tab.ts` | Tipo `DockTab` copiato invariato (va ridotto, vedi T0). |
| `ui/src/lib/layout/dock-width-store.ts` | Larghezza persistita in localStorage, già consumato da `AppShell`. |
| `ui/src/shell/shell-context.ts` + `ShellProvider` | Slot `setDock` / `setDockOpen` / `setDockCloseHandler` / `invokeDockClose` già cablati (Fase 3). |
| `ui/src/shell/ChatHeader.tsx` | Toggle dock presente (`PanelRight`); l'highlight dipende da `dockTab !== "none"`. |
| `ui/src/chat/components/TurnTimeline.tsx` | Renderizza già `GeneratedFileCard` / `CodeArtifactBlock` per segmenti `artifact` oggi mai emessi → si attivano con T3. |
| `ui/src/chat/api-shim.ts` | `setSessionDownloadUrlResolver` esiste ma **non è mai chiamato** → le card scaricano da `#`. Da installare (T2). |
| `react-pdf` | Già in `ui/package.json`. `pdfjs-dist` NO (solo transitivo) → va reso dipendenza diretta (T4). |

Da sapere:

- `data/adapters/pi/translate.ts` **non emette** chunk `artifact_*` / `presentation_preview`:
  in desktop oggi non esiste nessun artifact live. Senza T3 la tab Artifacts sarebbe sempre vuota
  e il gate "apertura automatica degli artifact durante lo stream" non è raggiungibile.
- Il porto `FilesPort` (`ui/src/data/files.ts`) non ha adapter: `createAppData()` non espone `files`.
- Il porto `SideThreadsPort` (`ui/src/data/sideThreads.ts`) non ha adapter (deciso in Fase 2,
  vedi `docs/ui-dock-feasibility.md`).
- `MainShell.tsx` passa all'header `dockTab={chrome.dockOpen ? 'plan' : 'none'}`: placeholder
  hard-coded da sostituire con lo stato reale (T1).
- Chiavi i18n già presenti nei locales potati: `artifacts.*`, `khub_file.*`, `sideThread.*`,
  `chat.subagent.*`, `dock.none_hint`, `header.toggle_dock.*`, `header.resize_dock`.

## 2. Decisioni di scope (con motivazione)

| Tab vendor | Esito Fase 5 | Perché |
| --- | --- | --- |
| `artifacts` | **PORTARE** (core) | Cuore del dock. Dati: file della chat (adapter nuovo) + artifact live sintetizzati da `translate.ts` (T3). |
| `khub_file` (anteprima file/PDF) | **PORTARE** come `file` | `KhubPdfViewer` → `dock/FilePreview.tsx`; worker pdfjs bundle locale, **mai** `unpkg.com` (app desktop offline; v. vincoli `CLAUDE.md`). Riusa chiavi `khub_file.*`. |
| `plan` | **PORTATO (desktop)** | Aggiunto dopo la v1: `dock/PlanDockPanel.tsx` + `usePlanState.ts`, alimentati dall'estensione pi `aion-plan` (v. `docs/ui-dock-feasibility.md`). Non si porta `TaskPlanManagerV4` del vendor. Il tab compare solo se la chat ha un piano. |
| `subagent` | **FUORI v1** | Stessa fonte: nessun `subagent_*`; il `SubagentPanel` del vendor dipende da `fetchConversationHistory` + `SubagentCard`. Non portati `SubagentPanel`, `SubagentCard`, `lib/subagent/panel-context`. |
| `thread` (side thread) | **PORTATO (desktop)** | Aggiunto dopo la v1, senza il lock single-turn: i thread hanno processi pi propri. V. §6 e `docs/architettura.md`, «Thread». |
| `memory` / `query_memory` / `navigation_memory` / `research` / `prompt_debug` | **FUORI** (già `drop` nel manifest) | Funzionalità server-only. |
| `agentdb` | **FUORI** | Non nel tipo già potato. |

Deviazione dalla lettera di `PLAN.md`, da riportare nel manifest (T0):

- `components/dock/ToolResultsPanel.tsx`: nel vendor **non è importato da nessuno** (grep
  sull'intero `chat-ui` = solo il file stesso). Pur essendo citato nella Fase 5 di `PLAN.md`,
  portarlo violerebbe il controllo "nessuna funzione senza chiamante". → disposition `drop`.
- `AgentFilesSection` / `ProjectFilesSection` / `DocumentsSection` / `project-ui`: dipendono da
  auth (`useStoredToken`), Knowledge Hub (`lib/api/agent-documents`) e progetti (flag `features.projects`
  spento). → `drop` in v1; la sezione "file chat" dell'`ArtifactsPanel` (session files + tool ledger)
  copre il caso d'uso desktop. Nessuna sezione aggiuntiva viene renderizzata (prop `agentSection`/
  `projectSection` = `null`).

## 3. Traccia A — dock funzionante (sempre in scope)

### T0 — Manifest e tipi (0,5 g)

- `docs/ui-port-manifest.md`: `ToolResultsPanel` → `drop` (motivo: orphan nel vendor); verificare le
  disposition dei file che vengono portati in questa fase (`ArtifactsPanel`,
  `StreamingContentPreview`, `KhubPdfViewer`) segnando il file di destinazione desktop.
- `ui/src/lib/layout/dock-tab.ts`: ridurre `DockTab` a
  `"none" | "artifacts" | "file"` (+ `"thread"` solo se la Traccia B è approvata).
  Tenere il tipo unico: è importato da `ChatHeader`, `MainShell` e (Fase 7) dal grep CI.
- Aggiornare `ui/scripts/port-closure.mjs` se l'entry graph cambia (nuovi entry del dock).

### T1 — `useDockState` + `DockShell` + wiring shell (1–1,5 g)

Nuovi file:

- `ui/src/dock/useDockState.ts` — estrae da `ChatWorkspace.tsx` (righe ~502, 1360–1390, 4057–4207,
  4453–4460) la sola logica dock:
  - `dockTab` / `lastActiveTab` / `toggleDock` / `closeDock` / `openTab(tab)`;
  - `availableTabs`: derivato da una **capability list** (`dock/capabilities.ts`:
    `{ plan: false, subagent: false, sideThread: <flag>, ... }`), niente tab stub — un tab esiste
    solo se esiste l'operazione sul data layer;
  - auto-open (vedi T3): `notifyArtifactActivity()` chiamato ai chunk artifact, **una sola volta per
    turno** (rif. comportamento vendor: `setDockTab("artifacts")` su `artifact_start` non-plan e su
    `artifact_end` con `savedPath`; niente `presentation_preview` che è server-only); se l'utente ha
    chiuso il dock durante il turno, non riaprirlo (`userClosedRef`).
- `ui/src/dock/DockShell.tsx` — tab bar copiata da `ChatWorkspace` (markup `dockTabs`, righe
  4108–4169: `@container` per il collasso icon-only sotto 5.5rem, colori active, X di chiusura) +
  body che renderizza il pannello del tab attivo. Nessuna logica dati qui.

Modifiche:

- `ui/src/shell/shell-context.ts`: `ShellChromeState` aggiunge `dockTab: DockTab`; `ShellActions`
  aggiunge `setDockTab(tab)` (il dock è riempito dalla chat, ma il toggle nell'header di default è
  renderizzato da `MainShell`, che deve vedere lo stato reale).
- `ui/src/shell/MainShell.tsx`: via il placeholder `dockTab={chrome.dockOpen ? 'plan' : 'none'}` →
  `dockTab={chrome.dockTab}`.
- `ui/src/chat/ChatView.tsx`: monta `useDockState`, riempie `setDock(<DockShell …/>)` +
  `setDockOpen(dockTab !== 'none')` + `setDockCloseHandler(closeDock)` nello stesso
  `useLayoutEffect` pattern del vendor (4443–4460), con cleanup `clearChrome` allo smontaggio.

Accetta: `pnpm --filter ui test` con `useDockState.test.ts` (nuovo): tab disponibili = capability;
toggle riapre l'ultimo tab (`lastActiveTab`); l'auto-open scatta una sola volta per turno e non
dopo chiusura manuale. Visuale: colonna che appare/sparisce con animazione, resize persistente,
drawer mobile con backdrop (già in `AppShell`).

### T2 — Adapter `files` + download URLs (1–1,5 g)

Il porto esiste (`data/files.ts`); serve l'implementazione v1 **senza Rust** (i comandi Tauri FS
sono Fase 6 — qui si fissa il contratto, Fase 6 sostituisce l'implementazione senza toccare i consumi):

- `ui/src/data/adapters/store/files.ts`: `createMemoryFiles({ conversations })`:
  - `toolLedger(convId)`: derivato dagli step dei messaggi assistent già persistiti
    (`ChatHistoryStep` tool segments → `ToolLedgerEntry{ tool, relativePath, mode, atMs }`);
  - `listFiles(convId, subdir)`: unisce `uploads/` (allegati immagini inviati, dal turn-store/chat
    adapter) + `workspace/` (percorso derivato dai tool segment di scrittura, vedi T3);
    filtro utente con `isUserFacingGeneratedFile` / `sessionFileKind` (già in `lib/session-file-paths.ts`);
  - `downloadUrl` / `readText` / `readBytes`: per gli upload in memoria rispondono dai bytes
    trattenuti; per i percorsi workspace restituiscono `null`/errore "not available" → il pannello
    mostra il file ma disabilita apertura/download (i bytes reali su disco arrivano con Fase 6).
  - Aggiungere `readBytes(conversationId, relativePath): Promise<Uint8Array | null>` al porto
    (serve all'anteprima PDF; documentare nel porto il consumante).
- `ui/src/data/index.ts`: `AppData.files` + wiring `createMemoryFiles`.
- `ui/src/chat/ChatView.tsx` (o `useConversation`): `setSessionDownloadUrlResolver((c, p) => files.downloadUrl(c, p) ?? '#')`
  al mount, clear allo smontaggio → le `GeneratedFileCard`/`CodeArtifactBlock` già in timeline
  tornano cliccabili.
- Persistenza uploads: il chat adapter (`data/adapters/pi/chat.ts`) passa gli allegati a
  `files.recordUpload` (metodo nuovo sull'adapter, non esposto nel porto pubblico) così la lista
  sopravvive al reload nella stessa sessione.

Accetta: `files.test.ts` (nuovo): ledger dagli step, filtro `derived/` e `.py/.log`, `readBytes`
solo per upload, `null` per workspace. Gate secondario: dopo un turno con scrittura file, la tab
Artifacts elenca i file; `grep -rn "fetch(" ui/src` resta vuoto.

### T3 — Artifact live da pi (translate + auto-open) (1,5–2 g, rischio medio)

Obiettivo: far arrivare al reducer gli stessi chunk artifact che nel web arrivavano via SSE,
sintetizzandoli dai tool event di pi.

1. **Verifica prerequisito** (mezza giornata, richiede chiave provider): registrare una run reale
   di pi (`PI_OFFLINE=1`, `--mode rpc`) con una chiamata `Write`/`Edit`, e fissare la forma di
   `tool_execution_update.partialResult` — la stessa procedura di `docs/ui-dock-feasibility.md`.
   Salvare la registrazione in `ui/src/data/adapters/pi/__fixtures__/` e allegare i risultati alla
   doc (aggiornare la tabella "What `translate.ts` emits today").
2. `translate.ts`: mappare i tool di scrittura (`Write`, `Edit`, `MultiEdit`, nomi da confermare sul
   recording) in chunk `{type:'artifact_start'|'artifact_content'|'artifact_end'}`:
   - `artifact_start`: al `tool_execution_start`, con `identifier = toolCallId`,
     `title = basename(path)`, `type` da estensione (→ `lib/artifacts.ts: artifactLanguage`);
   - `artifact_content`: dai parziali di `tool_execution_update` **solo se** il recording li
     conferma; **fallback**: nessun content, l'artifact nasce completo all'`end` (il gate resta:
     pannello si apre alla fine del tool);
   - `artifact_end`: al `tool_execution_end` con successo, `path = <relative_path>` usato
     dall'adapter files (stessa convenzione del ledger → il `downloadUrl` corrisponde).
   - Niente artefatti per tool di lettura/bash/grep; niente `isPlanArtifact` (il plan tab non esiste).
3. `chat/turn-store.ts`: registrare la callback per-chunk del turno (`onChunk` opzionale nel
   `startTurn`, chiamata nel loop `for await` prima del `reduceChunk`) → `ChatView` la collega a
   `dockState.notifyArtifactActivity` (su `artifact_start` non-plan e `artifact_end` con path).
   Niente listener globali.

Effetto collaterale voluto (verificare visivamente contro baseline): `TurnTimeline` inizia a
rendere `CodeArtifactBlock`/`GeneratedFileCard` per i tool di scrittura, come nel web. Se la
doppia card (tool card + artifact card) diverge dalla baseline, valutare al gate il filtro minimo
dei tool segments duplicati — decisione documentata, non refactor a colpo.

Accetta: test `translate.test.ts` con fixture del recording (start/content/end, tool fallito →
nessun artifact); test reducer di regressione già verdi invariati (i chunk sono gli stessi tipi);
gate reale: chat con `tauri dev`, richiesta "scrivi file hello.md" → dock si apre da solo,
StreamingContentPreview mostra i contenuti in streaming (o alla fine, nel fallback), file nella lista.

### T4 — `FilePreview` (ex KhubPdfViewer) + tab `file` (1 g)

- `ui/src/dock/FilePreview.tsx` da `components/chat/KhubPdfViewer.tsx` (249 righe, manifest `prune`):
  zoom/pagine/rotazione invariate; **sostituire** `pdfjs.GlobalWorkerOptions.workerSrc = "//unpkg.com/..."`
  con worker bundle locale: `pdfjs-dist` dipendenza diretta in `ui/package.json` (versione allineata
  a react-pdf 10.x) + `import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url"`; niente
  import di CSS via CDN (i CSS di react-pdf sono locali nel pacchetto).
- Contenuto via `files.readBytes` (PDF) e `files.readText` (testo/markdown/code → `<pre>` con le
  classi token esistenti); header con nome file e download (già nel markup vendor).
- Apertura: click su riga file in `ArtifactsPanel` e su `GeneratedFileCard`
  (`openFilePreview(conversationId, relPath)` passa da `useDockState`; il tab `file` entra in
  `availableTabs` solo mentre c'è un file selezionato — stesso pattern vendor `pdfUrl || khubLoading || khubError`).
- Stati loading/errore/vuoto: markup vendor (`khub_file.loading|error|empty`, chiavi già nei locales).

Accetta: test con fixture PDF in `readBytes` mock (Document renderizza sotto happy-dom almeno
senza crash + header/toolbar); gate visuale light/dark con la baseline della tab file.

### T5 — Pulizia dipendenze e i18n (0,5 g)

- Locales: `dock.none_hint` menziona ancora "Plan / Artefatti / Agent DB / Memoria / Prompt" →
  riscrivere ("Seleziona una tab (Artefatti…)"). Potare le chiavi morte dei tab non portati
  (`chat.subagent.panel.*`, chiavi plan-only) **solo se** senza chiamanti (grep); le chiavi
  `sideThread.*` restano se la Traccia B è approvata.
- `pnpm --filter ui lint && pnpm --filter ui build`: nessun import orfano verso i pannelli non portati.

## 4. Gate Traccia A (fine dock "ufficiale")

- Confronto fianco a fianco con le baseline Fase 0 (`preview_start` `ui-dev`, adapter mock iniettato):
  tab bar con 1–2 tab, stati vuoto/loading/errore di ogni pannello, light/dark, dock stretto
  (tab → icon-only), drawer mobile.
- `pnpm --filter ui test && pnpm --filter ui lint && pnpm --filter ui build` verdi.
- `pnpm tauri dev` con chiave provider: chat che scrive un file → auto-open Artifacts, lista file,
  anteprima PDF/testo, download upload, riapertura app: tab chiuso ma riapribile, larghezza persistita.
- Controlli "niente rumore": nessun `fetch(`, nessun import da `vendor/` o `next/*`, nessuna
  funzione in `@/data` senza chiamante (v. `PLAN.md` §Verifica).

## 5. Riepilogo file (Traccia A)

```
ui/src/dock/
  capabilities.ts        capability flags dei tab (plan/subagent/thread)
  useDockState.ts        tab state, auto-open, availableTabs          [nuovo]
  DockShell.tsx          tab bar (@container) + body                    [nuovo]
  ArtifactsPanel.tsx     copia potata dal vendor                         [nuovo]
  StreamingContentPreview.tsx  copia (~invariata)                       [nuovo]
  FilePreview.tsx        da KhubPdfViewer, worker pdfjs locale          [nuovo]
ui/src/data/adapters/store/files.ts                                     [nuovo]
ui/src/data/{index,files}.ts     AppData.files, readBytes               [mod]
ui/src/data/adapters/pi/translate.ts  artifact_* da tool_write          [mod]
ui/src/chat/{turn-store,ChatView}.ts(x)  onChunk, setDock*, resolver    [mod]
ui/src/shell/{shell-context,MainShell}.tsx  dockTab reale nel chrome    [mod]
ui/package.json          pdfjs-dist diretto                             [mod]
docs/ui-port-manifest.md, docs/ui-dock-feasibility.md                   [mod]
```

## 6. Traccia B — Side thread (condizionata, ~3–4 g) — decision point **D-B**

> **Superata.** I thread sono stati realizzati con un altro disegno: processi pi aggiuntivi, quindi il thread
> risponde insieme alla chat; contesto nel prompt di sistema, non nel primo messaggio; archivio in SQLite.
> Il disegno attuale è in `docs/architettura.md`, «Thread». Il testo che segue resta come storico.

Fattibile senza modifiche a pi (`docs/ui-dock-feasibility.md` §Side thread), a due condizioni:
adapter `SideThreadsPort` e accettazione del **lock single-turn** (il turno del side thread blocca
il main, un solo `runTurn` per sessione pi). Prima di iniziare serve il sì utente su D-B e su come
viene iniettato l'estratto ancorato (proposta: primo prompt del thread = estratto + domanda,
sessione forkata via `ConversationsPort.fork`).

Ordinamento interno (ogni passo testabile):

1. `ui/src/data/adapters/store/side-threads.ts`: conversazioni figlie (`parent_conversation_id` +
   anchor) sopra il memory store; wiring in `createAppData()`.
2. Porting `lib/side-thread/*` (4 file, ~870 righe, manifest `prune`): `anchor.ts` e
   `use-text-selection-anchor.ts` invariati; `use-side-thread-chat.ts` sostituisce
   `fetchConversationHistory`/`createSideThread` con i porti `conversations`/`sideThreads`;
   `use-side-thread-highlights.ts` invariato (usa `anchor.ts`).
3. `dock/SideThreadPanel.tsx` (338 righe, `prune`): via `next/link` (→ `@/router/Link`), via
   props `userId`/`token`; riutilizza `TurnTimeline` (già desktop) e `ShimmerText`/`AgentWorkingShimmer`.
4. `chat/components/SelectionThreadPopover.tsx` (78 righe) + aggancio alla selezione dentro
   `AssistantMessage`; `dockTab 'thread'` entra in `availableTabs` quando `sideThreadTarget` esiste.
5. Esecuzione: `openSideThread`/invio = `chat.runTurn` sulla conversazione figlia (fork + lock),
   con riuso di `useChatTurn`/turn-store chiave `side:<threadId>`.

Gate B: evidenziare un passaggio dell'ultima risposta → popover → "discuti" → tab thread con
storico proprio, ritorno al passaggio ("reveal"), due thread riapribili; test: adapter + hook con
client pi simulato (pattern di `chat.test.ts`).

Se D-B è rifiutato o slitta: Traccia B esce dalla Fase 5 (documentare in `PLAN.md`),
`DockTab` resta senza `"thread"`, chiavi `sideThread.*` potate in Fase 7.

## 7. Rischi

| Rischio | Mitigazione |
| --- | --- |
| `tool_execution_update` di pi non porta contenuto parziale (T3) | Fallback documentato in T3.2 (artifact completo all'end); il gate di auto-open resta soddisfatto; aggiornare la feasibility doc. |
| Doppia card tool+artifact divergente dalla baseline | Confronto baseline al gate; filtro tool segments deciso sui diff, non a intuito. |
| Auto-open fastidioso (si apre su ogni turn che tocca file) | Una apertura per turno + rispetto della chiusura manuale (`userClosedRef`); test dedicato. |
| `readBytes`/download su file workspace assenti finché non c'è Rust (Fase 6) | UI disabilita apertura/download con tooltip "non disponibile"; contratto del porto già giusto, Fase 6 cambia solo l'adapter. |
| worker pdfjs bundle → dimensione | Lazy: `React.lazy` su `FilePreview` (stesso pattern di mermaid/shiki), worker caricato solo alla prima anteprima; misurare nel check finale bundle. |
| Traccia B trascina via tempo la Traccia A | Traccia A completata e validata al gate prima di aprire B; B disattivabile senza toccare il resto. |

## 8. Checklist finale Fase 5

- [x] Manifest + feasibility doc aggiornati (T0; fixture T3 trascritta in `ui/src/data/adapters/pi/__fixtures__/write-edit-run.json` — replay live col provider ancora da fare)
- [x] `DockTab` ridotto, nessuna tab stub, nessuna dipendenza orfana
- [x] Test verdi: `useDockState`, `files` adapter, `translate` artifact, `FilePreview`, regressione reducer (156 test, 28 file)
- [ ] Baseline visuali superate (tab bar, pannelli, light/dark, mobile, dock stretto)
- [x] `pnpm --filter ui lint|test|build` verdi (verificati con `npm run lint|test|build` + `tsc -b` in `ui/`); `pnpm tauri dev` end-to-end con artifact reali ancora da fare
- [x] Grep CI puliti (no `fetch(`, no `vendor/`, no `next/*`, no funzioni dati senza chiamante)
- [ ] Bundle/RAM confrontati con `docs/misure-fase0.md` (chunk `FilePreview-*.js` ≈ 425 kB è già isolato dal main bundle — da misurare in dev)
- [x] Decisione D-B registrata (thread realizzati dopo la v1, v. §6)
