# Piano: ricreare da zero la chat-ui di AION Desktop

## Context

Oggi la UI desktop compila **in place** i componenti di `vendor/aion-agent/chat-ui` (alias `@/` → vendor, plugin `vendorResolve`, shim `next/*`) e li fa parlare con un **server finto** dentro la WebView: `ui/src/backend/local/install.ts` avvolge `window.fetch` e `routes.ts` risponde a ~15 route HTTP; `chatStream.ts` serializza gli eventi di pi come SSE che il vendor poi riparsa. Il risultato è rumore: 146 file / ~45.800 righe nel grafo di import di `ChatWorkspace`, di cui molti (ricerca, memorie, progetti, plan-execution, auth, branding, admin) non servono al desktop, e un `ChatWorkspace.tsx` da 6.662 righe che richiede ~93 export da 9 moduli `@/lib/api`.

Decisione presa: **rifare la UI da zero copiando solo ciò che serve**, con lo stesso aspetto (sidebar sinistra, dock destro, chat) e **senza** riscrivere chiamate API e rotte inutili. Questo ribalta la decisione "Pagina di chat" di `docs/architettura.md` (riuso del vendor senza copie): il costo accettato è che le copie non seguono più gli aggiornamenti del vendor; lo mitighiamo con un manifest di porting (vedi Fase 0).

Esito atteso: albero `ui/src/` autonomo (nessun alias verso il vendor, nessun fetch interceptor, nessuno shim Next), con un livello dati tipizzato e minimo che parla direttamente con pi (IPC) e con la shell Tauri.

## Decisioni già prese (dall'utente)

- **Dock destro, v1**: solo ciò che pi supporta: Artifacts/file, anteprima file/PDF, Sub-agent, Side thread, Piano (da verificare, vedi Rischi). Fuori: Memoria, Query/Navigation memory, Deep Research, Prompt debug.
- **Sidebar sinistra**: come la web, **inclusi progetti e automazioni** (componenti copiati, dati dietro feature flag: sezioni nascoste/vuote finché non esistono le fasi 4 del roadmap). **Automazioni realizzate** (`features.schedules` attivo, dati reali dalla shell): pagina `/schedules` e tab del progetto, vedi `docs/piano-automazioni.md`.
- Fuori per sempre (già da architettura): WhatsApp/Telegram, admin UI. Fuori dal porting: login/auth pages, `BrandingSync`, API keys, integrazioni.

## Architettura target

```
ui/src/
  main.tsx, App.tsx          entry + route table
  router/                    router History-API già esistente (history.ts) + <Link>/usePathname/useRouter propri
  shell/                     AppShell, ShellProvider, ChatHeader, Sidebar/* (ThreadSidebar spezzato), ProfileMenu, DesktopNavBar
  chat/                      ChatView, useConversation, useChatTurn, Composer/*, MessageList/*, TurnTimeline & co
  dock/                      DockShell (tab bar + resize), ArtifactsPanel, SubagentPanel, SideThreadPanel, PlanPanel
  domain/sse/                reducer.ts, types.ts, planDisplay, webToolParse, ... copiati INVARIATI da lib/sse
  data/                      PORTI tipizzati (interfacce): conversations, chat, models, profiles, files, sideThreads
  data/adapters/pi/          client.ts, translate.ts, shell.ts (spostati da backend/pi, già testati)
  data/adapters/store/       indice conversazioni (in memoria → Tauri/SQLite)
  screens/                   Models, ProviderKeys (esistenti, ricollegati)
  i18n/ styles/ lib/         locales it/en, theme tokens + globals.css, cn/uuid/format…
```

Alias unico `@/` → `ui/src/`. Spariscono `ui/vite/vendor-resolve.ts`, `ui/src/shims/*`, `ui/src/backend/local/*`, le `define` `NEXT_PUBLIC_*`.

### Cambi strutturali chiave

1. **Niente HTTP finto.** `useChatTurn` consuma un `AsyncIterable<ChatChunk>` prodotto da `data/adapters/pi` (`translate.ts` → `ChatChunk` → `reduceChunk`), senza serializzare/riparsare SSE. `lib/sse/*` resta **identico** (è puro, è il contratto con i componenti di rendering).
2. **Porti al posto di `@/lib/api/*`.** Ogni componente importa da `@/data/*` solo le funzioni che usa davvero; l'adapter le implementa su pi/shell. Nessuna route "non disponibile" da rispondere: ciò che non c'è non viene chiamato.
3. **`ChatWorkspace` spezzato** (6.662 righe → ~10 moduli): `ChatView` (layout), `useConversation` (storia, titolo, profilo, branch), `useChatTurn` (stream, stop, recovery, persist), `useComposerState` (testo, allegati, modello, modalità), `useDockState`, `Composer`, `MessageList`, `UserMessage`, `AssistantTurn`. Stato condiviso via contesti piccoli, non via 55 `useCallback` in un componente.
4. **`ThreadSidebar` (2.129 righe) spezzato**: `Sidebar`, `SidebarSection`, `ConversationRow`, `FolderRow`, `FolderSubmenu`, `ProjectTree`, `SidebarProfileMenu`, `DesktopNavBar` (la barra Desktop oggi in `DesktopMainShell` diventa una sezione nativa, non più un wrapper).

## Superficie dati minima (cosa serve davvero)

Derivata da `ChatWorkspace`, `ThreadSidebar`, `lib/shell/*` e dai pannelli del dock (da confermare con il manifest di Fase 0):

| Porto | Operazioni | Backend |
| --- | --- | --- |
| `chat` | `runTurn(conv, prompt, attachments, model, thinking)`→chunk, `stop`, `answerElicitation`, stato "turno attivo" | pi RPC (`prompt`, `abort`, `extension_ui_response`) |
| `conversations` | list, get, rename, delete, favorite, set profile, history messages, upsert/delete message, fork (branch), patch timeline | indice shell (SQLite) + sessioni JSONL di pi |
| `folders` | list/create/rename/delete, move chat | indice shell |
| `models` | list modelli, selezione per chat, livello di ragionamento | pi `get_available_models`, `set_model`, `set_thinking_level` |
| `profiles` | list (+ get); editor in fase successiva | `agents/<slug>/` via shell |
| `files` | upload/lista file della chat, URL di download/anteprima, tool ledger per l'ArtifactsPanel | `sessions/<radice>/{uploads,workspace}/` via shell |
| `sideThreads` / `subagent` | list/create side thread, storia di una sub-conversazione | indice shell; i thread girano in processi pi propri (`docs/architettura.md`, «Thread»); sub-agent da verificare |
| `identity` | utente locale fisso (nessuna chiamata) | costante |

**Non si porta**: `/v1/chat/prepare*`, integrations pending/runtime-errors, `llm-providers` come HTTP, prompt snapshots, rate message, khub file, tutta `plan-execution`, `research`, `project-memory`, `query-memory`, `user-memory`, `user-preferences` (preferenze in localStorage), auth/login.

## Fasi

**Fase 0 – Inventario e baseline (nessun cambio di comportamento)**
- Committare lo script di closure (`ui/scripts/port-closure.mjs`, già prototipato: entry `ChatWorkspace`, `ThreadSidebar`, `AppShell`, `ChatHeader`, `SidebarProfileMenu`) che produce `docs/ui-port-manifest.md`: per ogni file del grafo → disposizione (`copia identica` / `copia+pota` / `riscrivi` / `scarta`) e commit sorgente `c860fcd`. Questo è anche lo strumento per confrontarsi con futuri aggiornamenti del vendor.
- Catturare screenshot di baseline della UI attuale (chat vuota, chat con tool/ragionamento/approvazione, sidebar con cartelle, dock aperto per ogni tab, light/dark, mobile/desktop) con `preview_start` `ui-dev`: sono il riferimento per "stessa UI".
- Spostare il codice attuale in `ui/legacy/` (fuori da tsconfig/vite, solo riferimento, eliminato in Fase 7).

**Fase 1 – Fondamenta**
- `styles/`: copiare `globals.css` + `theme-tokens.css` (807 righe), potare classi morte dopo la Fase 4; font Inter già in dipendenze.
- `i18n/`: copiare `i18n-store`, `use-t`, `locale-options`, locales **it/en** potati alle sole chiavi usate (oggi 9.585 righe di locale nel grafo); unire con `i18n/desktop.ts`.
- `lib/`: `cn`, `uuid`, `format-turn-time`, `extract-message-text`, `markdown/markdownCodeComponents`, `hooks/use-breakpoint`, `use-auto-resize-textarea`, `theme/*`.
- `router/`: estendere `history.ts` con `Link`, `usePathname`, `useRouter` propri (sostituiscono `next/*`); `React.lazy` al posto di `next/dynamic`.
- Alias `@/` → `ui/src`, rimuovere plugin/alias vendor da `vite.config.ts` e `tsconfig`.
- Gate: pagina con token/tema che coincide con la baseline in light/dark.

**Fase 2 – Dominio e adapter pi**
- Copiare `lib/sse/*` **invariato** in `domain/sse/` + test del reducer con fixture.
- Spostare `backend/pi/{client,shell,translate}.ts` (+ test esistenti) in `data/adapters/pi/`.
- Definire i porti `@/data/*` e l'adapter di `chat` (`runTurn` come async iterable: porta la logica di `chatStream.ts` senza `Response`/SSE).
- Adapter `conversations` in memoria (stessa interfaccia della versione persistente, vedi Fase 6).
- Gate: test verdi con registrazioni reali di eventi pi; un turno completo in un test d'integrazione con client pi simulato.

**Fase 3 – Frame e sidebar sinistra**
- `AppShell` + `ShellProvider` (copia pota: solo header/dock/sidebar-open/dock-width; via tunings panel se non serve), `ChatHeader`, `VersionTag`.
- Sidebar: spezzare `ThreadSidebar`; copiare `use-conversation-threads`, `use-chat-folders`, `use-collapsed-sections`, `branch-tree`, `stream-activity`, `date-groups`; `use-sidebar-projects` + `ProjectTree` con dati dietro flag `features.projects/schedules` (vuoti allora; oggi entrambi attivi, per le automazioni vedi `docs/piano-automazioni.md`); `ExportChatDialog`; `SidebarProfileMenu` ridotto (lingua, tema, impostazioni; niente account/branding/logout).
- `DesktopNavBar` integrata (Modelli, Impostazioni, Debug).
- Gate: confronto fianco a fianco con la baseline; lista per data, preferiti, ricerca, rinomina, elimina, cartelle e drag&drop, collasso a rail, drawer mobile.

**Fase 4 – Chat (cuore)**
Ordine di porting, ogni passo con la chat funzionante:
1. `ChatView` + `useConversation` + `useChatTurn` con rendering minimo (testo).
2. `MessageList`: `UserMessage`, `AssistantTurn`, `TurnTimeline`, `CompactTurnActivity`, `ReasoningDisclosure`, `StatusProgressCard`, `ShimmerText`, `AgentStepLabel`, markdown (`MarkdownCodeBlock`, `MermaidBlock`, `CodeArtifactBlock`, `GeneratedFileCard`, `WebResearchViews`, `MessageActions`, `BranchNavigator`, `ElicitationCard`) con `mermaid`, `shiki`, `katex` caricati dinamicamente.
3. `Composer`: textarea auto-resize, allegati + `ChatDragDrop` + `CircularUploadProgress`, `ModelSelectChip`, `ProfileSelectorDropdown`, `AgentModeSelectChip`, `ComposerOptionRow`, `ContextBudgetBar`, stop. Voice dictation: da decidere (nel manifest come "scarta" di default).
4. `ChatEmptyState`, recovery dello stream (`stream-recovery`, `merge-chat-history`, `use-conversation-transcript`), modifica messaggio/branch, titolo automatico.
- Scartati dal grafo: `DeepResearchPanel`, `MemoryDockPanel`, `ProjectMemory`, `QueryMemory`, hook `use-plan-execution-*` (finché il Piano non è verificato), `PiiReviewArtifactBlock`, `SessionCharts` solo se non usato dagli artifact.
- Gate: chat reale su pi: streaming, ragionamento, tool, approvazione, stop, riapertura conversazione, modifica/branch, allegati.

**Fase 5 – Dock destro**
- `DockShell` (tab bar con tab "container query", resize persistente `dock-width-store`, drawer mobile) e `useDockState` (stesso `DockTab` ridotto).
- Pannelli: `ArtifactsPanel` (+ `ToolResultsPanel`, `StreamingContentPreview`, sezioni file chat/agente), anteprima file/PDF (`KhubPdfViewer` → `FilePreview`, `react-pdf` lazy), `SubagentPanel` + `panel-context`, `SideThreadPanel` + `lib/side-thread/*` + `SelectionThreadPopover`, `PlanDockPanel`/`PlanPanel` (se verificato).
- Gate: ogni tab confrontato con baseline; apertura automatica degli artifact durante lo stream.

**Fase 6 – Persistenza (Rust, parallelizzabile con 3–5)** — piano di implementazione dettagliato: `docs/piano-fase-6-storage.md` (scope: SQLite senza FTS5, file su disco, ripresa sessione pi con un solo processo, allegati di testo generici)
- Comandi Tauri per l'indice conversazioni/cartelle (SQLite in `index.db`) e per `sessions/<radice>/`; gli adapter `shell/*` implementano i porti su IPC, lo store in memoria resta come ripiego browser/test. Riferimento: sezione "Dove stanno i dati" di `docs/architettura.md`.
- **Stato (2026-12-15)**: T0–T5 fatti su `UI` (spike sessioni pi, indice SQLite, file su disco, adapter TS, sessione pi per conversazione, allegati di testo). T6 = documentazione e pulizia (vedi sezione "Esito" del piano). Resta: verifica manuale con chiave provider di `fork` e `get_fork_messages` (T0 punti 3b e 4) e dei passi con `pnpm tauri dev`; FTS5 rimandato a una migrazione futura.

**Fase 7 – Cutover e pulizia**
- Eliminare `ui/legacy/`, `ui/vite/vendor-resolve.ts`, shim, `backend/local`, dipendenze non più usate (`knip`/`depcheck`), classi CSS morte.
- Aggiornare `docs/architettura.md` (decisione "Pagina di chat", sezioni "Frontend desktop" e "Organizzazione del repository"), `README.md`, `ui/src/*/README.md` e **`CLAUDE.md`** (il vincolo "adattamenti in `ui/src/shims/` e `ui/src/backend/`" non vale più). Ogni file copiato porta in testa l'attribuzione Apache-2.0 AION_Agents + commit sorgente; verificare `NOTICE`.
- Il submodule `vendor/aion-agent` resta come riferimento in sola lettura (rimozione da valutare dopo).
- Misurare: JS iniziale, RAM WebView (obiettivo <250 MB totali), confrontare col budget.

## File critici

- Da leggere/copiare (sorgente, sola lettura): `vendor/aion-agent/chat-ui/components/chat/ChatWorkspace.tsx`, `components/layout/{ThreadSidebar,AppShell,ChatHeader,SidebarProfileMenu,MainShell}.tsx`, `components/dock/*`, `lib/sse/*`, `lib/shell/*`, `app/globals.css`, `styles/theme-tokens.css`.
- Da riusare (nostri): `ui/src/backend/pi/{client,shell,translate}.ts` (+ test), logica di `ui/src/backend/local/chatStream.ts` e `store.ts`, `ui/src/router/history.ts`, `ui/src/screens/{Models,ProviderKeys}.tsx`, `ui/src/i18n/desktop.ts`, `src-tauri/src/{pi,secrets}.rs`.
- Da modificare: `ui/vite.config.ts`, `ui/tsconfig.app.json`, `ui/package.json`, `ui/src/main.tsx`, `ui/src/App.tsx`.

## Rischi e punti da verificare

- **Side thread**: realizzati dopo la v1 con processi pi aggiuntivi (`docs/architettura.md`, «Thread»).
- **Piano / Sub-agent**: dipendono da eventi (`orchestration_plan_pending`, sub-conversazioni) che il traduttore di pi non emette oggi. Verificare in Fase 2 con registrazioni reali; se non esistono, il tab resta fuori dalla v1 (non si portano stub).
- **Chat in parallelo**: le chat normali condividono un processo pi con lock single-turn (i thread no); le chat in parallelo arrivano con il ciclo di vita multi-processo (un processo per chat, `docs/architettura.md` § "Ciclo di vita di pi"), non in Fase 6.
- **Parità visiva**: il vendor è la fonte di verità solo fino al commit `c860fcd`; le baseline di Fase 0 evitano discussioni su "uguale".
- **Divergenza dal vendor**: gli aggiornamenti upstream non arrivano più da soli; il manifest + il commit sorgente per file permettono un `git diff` mirato.
- **Dimensione**: grafo attuale 146 file/45,8k righe; stima dopo la potatura 25–30k (da confermare col manifest). `ChatWorkspace` e `ThreadSidebar` sono la parte più rischiosa: portarli per estrazione incrementale, mai riscrittura totale.
- **Licenza**: Apache-2.0 consente la copia; mantenere attribuzioni. Nulla da `config_proprietary/` o altro escluso dal CLAUDE.md.

## Verifica end-to-end

- `pnpm --filter ui lint && pnpm --filter ui build` e `pnpm --filter ui test` (vitest: reducer, translate, adapter, store) a ogni fase.
- Confronto visivo con le baseline di Fase 0 tramite `preview_start` `ui-dev` (adapter mock nel browser: stessa schermata, light/dark, resize mobile con `resize_window`).
- Prova reale: `pnpm tauri dev` con pi e una chiave provider: chat con tool e approvazione, stop, riapertura app (persistenza).
- Controllo "niente rumore": nessun `fetch(` verso origini sentinella, nessun import da `vendor/` o `next/*` (grep in CI), nessuna route/funzione di `data/*` senza chiamante.
- Misure finali: dimensione bundle iniziale e RAM, confrontate con la build attuale.