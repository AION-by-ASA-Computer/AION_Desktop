# Piano di implementazione — Fase 6: persistenza (Rust)

> Piano approvato; è citato da
> `ui/src/data/adapters/store/files.ts` e da `PLAN.md` § Fase 6.
> Deriva da `PLAN.md` § "Fase 6 – Persistenza". **Layout su disco rivisto il 2026-12-15**: una cartella per chat sotto
> `sessions/<radice>/` (vedi § "Revisione del layout" in fondo); i passi T1–T5 qui sotto riportano già i percorsi nuovi. Da leggere prima: `docs/architettura.md`
> § "Dove stanno i dati" e § "Ciclo di vita di pi", `docs/piano-fase-5-dock.md` (T2, contratto `files`).

## Context

Oggi tutto il livello dati del desktop vive in memoria: `createMemoryStore()` (conversazioni,
cartelle, messaggi) e `createMemoryFiles()` (byte degli upload) si perdono a ogni riavvio, e pi
gira con `--no-session` in un solo processo (`src-tauri/src/pi.rs`), quindi anche il contesto del
modello sparisce. I porti (`ui/src/data/{conversations,folders,files}.ts`) sono già il contratto
giusto: la Fase 6 mette dietro di loro un'implementazione persistente nella shell Rust, cambiando
la UI solo nella composition root (`ui/src/data/index.ts`) e in pochi punti mirati.

Scope deciso con l'utente:

- **Indice in SQLite** (`index.db`): conversazioni, messaggi (timeline UI), cartelle, rami. **Niente FTS5**
  (la ricerca resta sui titoli lato client; FTS5 arriverà con una migrazione di schema).
- **File su disco** in `sessions/<cartella-chat>/`: upload, file scritti dall'agente, contesto di pi, anteprima e download reali.
- **Ripresa della sessione pi**: un solo processo pi; ogni chat ha il suo file JSONL e la sua
  cartella di lavoro; cambiare chat = `switch_session`. Il modello ricorda la chat anche dopo il riavvio.
  **Fuori**: un processo per chat e chat in parallelo (resta il lock single-turn; i thread, aggiunti dopo,
  hanno processi propri: `docs/architettura.md`, «Thread»).
- **Allegati generici**: oltre alle immagini, il composer accetta file che pi sa leggere con `read`
  (testo, markdown, CSV, JSON, codice). PDF/Office restano fuori finché non esiste `aion-extract`
  (pi `read` legge solo testo e immagini: allegarli ingannerebbe il modello).

Esito: chiudo e riapro l'app → sidebar, cartelle, transcript, rami, file del dock e memoria del
modello sono tutti lì.

## Decisioni di progetto (con motivo)

| Tema | Decisione | Perché |
| --- | --- | --- |
| Chi possiede le regole | **Rust** (titolo dal primo messaggio, limiti cartelle, `branchInfo`, cancellazione a cascata). L'adapter TS è un involucro sottile di `invoke`. | Anche il pianificatore delle automazioni (shell, futuro) scriverà chat senza UI: le regole devono stare dove stanno i dati. |
| Transcript UI vs sessione pi | SQLite tiene la **timeline UI** (fonte per la UI); il JSONL di pi tiene il **contesto del modello**. Non si ricostruisce la UI dal JSONL. | La timeline contiene card di approvazione, artifact, stati che il JSONL non ha. |
| Store in memoria | **Resta** e viene scelto quando `isTauri()` è falso (preview `ui-dev` nel browser, test). | Le baseline visuali e i test continuano a girare senza shell. |
| Cartella di una chat e dei suoi rami | Una cartella per chat radice, `sessions/<root_id>/{uploads/, workspace/, .pi/}`, **condivisa dai rami**; ogni chat (radice o ramo) ha il proprio `.jsonl` in `.pi/`. | `fork` di pi crea la nuova sessione con la stessa `cwd` della sorgente; copiare cartelle costerebbe spazio e confonderebbe i percorsi già citati nella storia. Una sola cartella per chat si cancella, si esporta e si ispeziona in blocco (come in AION Agents). |
| Edit/rigenera ↔ pi | Invariante: i messaggi utente del ramo attivo di pi = i messaggi utente del transcript. Prima di ogni prompt l'adapter riallinea con `fork(entryId)` (riavvolge pi). | Oggi "rigenera" lascia nel contesto del modello lo scambio cancellato; con la persistenza l'errore diventerebbe permanente. |
| Comandi Tauri | `async` (fuori dal main thread), una `Mutex<Connection>` in stato gestito, WAL. | Le query non devono bloccare la finestra. |
| Download/anteprima | `convertFileSrc` + asset protocol con scope `$APPDATA/sessions/*/uploads/**` e `$APPDATA/sessions/*/workspace/**` | `downloadUrl` del porto è sincrono: un URL `asset://` lo soddisfa senza blob in memoria. Lo scope esclude `.pi/`: la WebView non legge i `.jsonl`. |
| Crate | `rusqlite` con feature `bundled` (MIT; SQLite è pubblico dominio). | Nessuna dipendenza di sistema, licenza compatibile con prodotto chiuso. |

## T0 — Spike sessioni pi (0,5–1 g, **bloccante per T4**)

Verificare con il binario reale (test Rust `#[ignore]`-abile come `pi_answers_get_state` in
`pi.rs`, nessuna chiave necessaria per i punti 1–3):

1. pi avviato **senza** `--no-session` con `PI_CODING_AGENT_SESSION_DIR`: crea file di sessione
   all'avvio o solo al primo messaggio? (Non vogliamo un JSONL spazzatura per ogni avvio.)
2. `switch_session` verso un file creato dalla shell con la sola intestazione
   `{"type":"session","version":3,"id":…,"timestamp":…,"cwd":"<data>/sessions/<dir>/workspace"}` è accettato,
   e la `cwd` dei tool diventa quella dell'intestazione (`read` di un percorso relativo).
3. `get_state.sessionFile` riflette lo switch; `fork(entryId)` da una sessione così aperta scrive
   il nuovo file in `sessions/` con la stessa `cwd`.
4. (Con chiave) dopo un turno, `get_fork_messages` restituisce l'`entryId` del messaggio utente.

**Esito (2026-12-15, pi 1.10.0, binario reale, cartelle temporanee, nessuna chiave).** Misurato sul layout originale (`files/…`, `sessions/<id>.jsonl`): i nomi delle cartelle nella tabella sono quelli di allora e restano di proposito; il comportamento osservato (la `cwd` segue l'intestazione) non dipende dal nome:

| # | Verifica | Esito |
| --- | --- | --- |
| 1 | Senza `--no-session` pi crea file all'avvio? | **No.** `get_state.sessionFile` riporta un percorso, ma il file non esiste finché non c'è attività: nessun JSONL spazzatura per ogni avvio. |
| 2 | `switch_session` verso un file creato dalla shell (solo intestazione, `cwd` = `files/A`) | **OK.** `cancelled:false`; il comando `bash` di pi prima dello switch gira in `files/_debug`, dopo lo switch in `files/A` → la `cwd` dei tool segue l'intestazione. **Il fallback (riavvio per chat) non serve.** |
| 3a | `get_state.sessionFile` dopo lo switch | **OK**, coincide con il file indicato. |
| 3b | `fork(entryId)` da una sessione aperta così | **Da provare con una chiave** (servono messaggi utente: `get_fork_messages` è vuoto senza turni). |
| 4 | `get_fork_messages` dopo un turno | **Da provare con una chiave** (stesso motivo). |

Note: dopo lo switch pi appende subito `model_change` e `thinking_level_change` al file di
intestazione (il file non resta "solo header"); il percorso di `get_state` è su `/private/var/...`
su macOS (il symlink `/var` è risolto), quindi **confrontare i percorsi dopo `canonicalize`**.
Script dello spike: ricostruibile dai punti sopra (RPC `get_state`, `switch_session`, `bash pwd`).
I punti 3b e 4 restano un controllo manuale al primo `pnpm tauri dev` con una chiave, prima di chiudere T4.

~~Fallback se 2 fallisce: `PiState::restart_in(cwd, session)` — riavvio del processo con
`--session <file>` e `current_dir` della chat a ogni cambio chat (più lento, stessa interfaccia
verso la UI). Esito trascritto in questo documento prima di T4.~~ (non necessario, vedi esito)

## T1 — Indice SQLite nella shell (2–3 g)

Nuovi file Rust (`src-tauri/src/store/`):

- `mod.rs` — `IndexState { conn: Mutex<Connection> }`, apertura di `<app_data>/index.db` nel
  `setup` di `lib.rs` (WAL, `foreign_keys=ON`), errore di apertura conservato come fa `PiState`.
- `schema.rs` — migrazioni numerate con `PRAGMA user_version` (v1). Tabelle:
  - `conversations(id PK, title, profile_slug, metadata JSON, folder_id → folders ON DELETE SET NULL,
    created_at, updated_at, forked_from_id, root_id, fork_seq, pi_session TEXT NULL, session_dir TEXT)` (nella v1 la colonna si chiamava `files_dir`; la v2 la rinomina, vedi § "Revisione del layout")
  - `messages(conversation_id → conversations ON DELETE CASCADE, id, seq, role, content, created_at,
    body JSON /* timeline, steps, attachments, reasoning, … */, pi_entry_id TEXT NULL,
    PK(conversation_id, id), UNIQUE(conversation_id, seq))`
  - `folders(id PK, name, name_key UNIQUE /* lower-case */, position, created_at, updated_at)`
- `conversations.rs`, `folders.rs`, `branches.rs` — porting 1:1 della logica di
  `ui/src/data/adapters/store/memory.ts` (stessi limiti: `TITLE_MAX_CHARS=60`, `FOLDER_NAME_MAX=128`,
  `MAX_FOLDERS=200`; stessi codici errore `FolderErrorCode`; `branchInfo` con `current_index`
  1-based). `upsert_message` e `delete_message` in transazione (rinumerazione di `seq`).
- `commands.rs` — un comando per metodo dei porti: `conv_list`, `conv_get`, `conv_rename`,
  `conv_update_metadata`, `conv_set_profile`, `conv_delete`, `conv_history`, `conv_upsert_message`,
  `conv_delete_message`, `conv_patch_timeline`, `conv_fork`, `folder_list|create|update|delete|move`.
  Errori come `{ code, message }` serializzato, così l'adapter ricostruisce `FolderError`.
- `conv_delete` rimuove anche i file di sessione pi della sotto-albero e, quando nessuna conversazione
  rimasta usa la cartella, tutta `sessions/<dir>/` (cancellazione definitiva: è l'azione
  "elimina chat" dell'utente).

Modifiche: `src-tauri/Cargo.toml` (`rusqlite = { version = "0.3x", features = ["bundled"] }`,
`uuid` per gli id dei rami/cartelle), `src-tauri/src/lib.rs` (`mod store`, `app.manage`,
`generate_handler!`).

Test Rust: ogni scenario di `memory.test.ts` (15 casi) riscritto contro un DB `:memory:` — stessa
lista, stessi nomi, così la parità dei due adapter è verificabile a colpo d'occhio; più: migrazione
da DB vuoto, riapertura dello stesso file (persistenza), FK a cascata.

## T2 — File della chat su disco (1,5–2 g)

Nuovo `src-tauri/src/files.rs`:

- Percorsi: `sessions/<session_dir>/` (= id della radice), sottocartelle `uploads/<uuid>/<nome>` e `workspace/` (stessa
  convenzione di `toTurnAttachments` in `ui/src/chat/lib/composer-attachments.ts`).
- **Sicurezza percorsi**: id conversazione validato (UUID / `[A-Za-z0-9_-]`), percorso relativo
  rifiutato se assoluto o con `..`; risoluzione + `canonicalize` sotto la cartella della chat prima
  di ogni lettura/scrittura. Test dedicati (traversal, symlink in uscita).
- Comandi: `files_upload` (corpo raw `tauri::ipc::Request`, header con nome/mime; restituisce
  `AttachmentRef`), `files_list(conv, subdir)` (`uploads/` = albero upload; `workspace/` = radice
  della cartella esclusi `uploads/` e file nascosti; `""` = entrambi), `files_read(conv, rel)`
  (`tauri::ipc::Response` con i byte), `app_paths()` (cartella dati, per `convertFileSrc`).
- Pulizia all'avvio: cartelle in `sessions/` (salvo `_pi` e `_debug`) senza conversazione e più vecchie di 24 h (upload fatti
  in una chat mai inviata).
- `tauri.conf.json`: `app.security.assetProtocol = { enable: true, scope: ["$APPDATA/sessions/*/uploads/**", "$APPDATA/sessions/*/workspace/**"] }`;
  `Cargo.toml`: feature `protocol-asset` di `tauri`; capability per i nuovi comandi in
  `src-tauri/capabilities/default.json` se richiesta.

## T3 — Adapter TS e composition root (1,5 g)

Nuovi file `ui/src/data/adapters/shell/`:

- `ipc.ts` — wrapper tipizzati dei comandi (stesso ruolo di `adapters/pi/shell.ts`), mappatura
  errori → `FolderError`.
- `conversations.ts` / `folders.ts` — implementano `ConversationsPort` / `FoldersPort` su `ipc.ts`;
  scritture serializzate per conversazione (coda di promise) così l'ordine di `seq` non dipende
  dall'ordine di arrivo delle `invoke`.
- `files.ts` — implementa `FilesPort`: listing/upload/lettura via `ipc.ts`; `downloadUrl` =
  `convertFileSrc(<data>/sessions/<dir>/<rel>)` (cartella dati letta una volta da `app_paths`);
  `toolLedger` resta derivato dalla storia (estrarre la funzione da `adapters/store/files.ts` in un
  modulo condiviso, senza duplicarla).

Modifiche:

- `ui/src/data/index.ts`: `createAppData()` sceglie `shell/*` se `isTauri()`, altrimenti gli
  adapter in memoria (commento con il motivo: preview browser e test).
- `ui/src/data/adapters/pi/chat.ts`: in `finish()` **attendere** la scrittura del messaggio
  assistente prima di `channel.close()` (oggi è `void`: con l'IPC la rilettura della storia in
  `ChatView` arriverebbe prima del dato); `files.recordUpload` diventa opzionale e non serve più
  con l'adapter shell (i byte sono già su disco).
- Header dei moduli in memoria (`memory.ts`, `store/files.ts`) e del porto `files.ts`: rimuovere
  i "until Phase 6", descrivere il nuovo ruolo (fallback browser/test).

Test vitest: `shell/*.test.ts` con `mockIPC` di `@tauri-apps/api/mocks` — nomi dei comandi,
payload, mappatura errori, serializzazione delle scritture, `downloadUrl` → URL asset.

## T4 — Sessione pi per conversazione (2–3 g, dopo T0)

Rust (`src-tauri/src/session.rs` + `pi.rs`):

- `rpc_command`: via `--no-session` (salvo esito diverso di T0); la `cwd` di avvio resta
  `sessions/_debug` per la pagina PiDebug.
- Comando `conv_session(conv) -> { sessionPath, cwd, created }`: se la conversazione ha
  `pi_session` lo restituisce; se è una radice nuova crea `sessions/<id>/workspace/` e il file
  `sessions/<id>/.pi/<id>.jsonl` con la sola intestazione (formato di `pi/bin/pi/docs/session-format.md`);
  per un ramo restituisce `created=false` e `sessionPath=null` (lo crea il `fork` di pi, sotto).
- Comandi `conv_set_session(conv, path)` e `msg_set_pi_entry(conv, msgId, entryId)` per
  l'adapter chat (non esposti nei porti UI).

TS (`ui/src/data/adapters/pi/session-sync.ts`, nuovo, usato solo da `chat.ts`):

- `ensureSession(conv)` prima di ogni prompt, al posto di `new_session` + `piConversationId`:
  1. confronta `get_state.sessionFile` con il percorso atteso (niente cache: un `pi_restart` per
     cambio chiave non emette `pi://exit`, quindi la cache di oggi sbaglierebbe);
  2. radice → `switch_session(path)`;
  3. ramo senza sessione → switch alla sessione del genitore, `fork(entryId del messaggio utente a
     fork_seq)`, `get_state.sessionFile` → `conv_set_session`;
  4. riallineamento: se pi ha messaggi utente oltre l'ultimo `pi_entry_id` del transcript
     (rigenera, messaggio cancellato) → `fork` sul primo in eccesso e aggiorna `pi_session`.
- Dopo `agent_settled`: `get_fork_messages` → ultimo `entryId` → `msg_set_pi_entry` sul messaggio
  utente del turno.
- Chat senza `pi_entry_id` (create prima della Fase 6, o turno rifiutato prima del run): nessun
  riallineamento possibile → si prosegue sulla sessione esistente (documentato, nessun crash).

Test: `session-sync.test.ts` con pi simulato (pattern di `chat.test.ts`): radice nuova, riapertura
dopo restart, ramo, rigenera, chat legacy senza entry; `chat.test.ts` aggiornato per `ensureSession`.

## T5 — Allegati generici nel composer (1–1,5 g)

- `ui/src/chat/lib/composer-settings.ts`: accanto a `isAttachableImage`, `isAttachableText`
  (mime `text/*`, `application/json`, estensioni di codice/markdown/CSV; limite di dimensione con
  costante motivata). PDF/Office rifiutati con messaggio dedicato.
- `ui/src/chat/lib/composer-attachments.ts` (+ test): un allegato non-immagine viene **caricato**
  con `files.upload` (progresso nell'anello esistente) invece di essere letto in base64; le immagini
  restano inline in `images` **e** vengono salvate su disco (anteprima dopo il riavvio).
- `ui/src/data/adapters/pi/chat.ts`: il prompt inviato a pi riceve in coda l'elenco dei percorsi
  allegati non-immagine ("file allegati, leggili con read: uploads/…"); il messaggio utente salvato
  resta il testo originale (i chip vengono da `attachments`).
- i18n it/en: tipo non supportato, PDF/Office non ancora leggibili, upload fallito.

## T6 — Documentazione e pulizia (0,5 g)

- `docs/architettura.md` § "Dove stanno i dati": `sessions/<radice>/{uploads,workspace,.pi}`
  condivisa dai rami, `index.db` senza FTS5 per ora.
- `PLAN.md` § Fase 6: rimando a questo documento; § Rischi: "chat in parallelo" spostata alla fase
  del ciclo di vita multi-processo.
- `docs/ui-port-manifest.md` non cambia (nessun file vendor nuovo).

## File toccati (riepilogo)

```
src-tauri/src/store/{mod,schema,conversations,folders,branches,commands}.rs   [nuovi]
src-tauri/src/{files,session}.rs                                                [nuovi]
src-tauri/src/{lib,pi}.rs, Cargo.toml, tauri.conf.json, capabilities/default.json [mod]
ui/src/data/adapters/shell/{ipc,conversations,folders,files}.ts (+ test)         [nuovi]
ui/src/data/adapters/pi/session-sync.ts (+ test)                                 [nuovo]
ui/src/data/index.ts, adapters/pi/chat.ts, adapters/store/{memory,files}.ts      [mod]
ui/src/chat/lib/{composer-settings,composer-attachments}.ts, i18n/locales/*.json [mod]
docs/architettura.md, PLAN.md, docs/piano-fase-6-storage.md                      [mod/nuovo]
```

## Rischi

| Rischio | Mitigazione |
| --- | --- |
| `switch_session` verso un file creato dalla shell non cambia la `cwd` | T0 lo verifica per primo; fallback riavvio di pi con `--session` + `current_dir` dietro lo stesso comando. |
| Corsa tra scrittura del messaggio e rilettura della storia | `finish()` attende la scrittura; coda per conversazione nell'adapter. |
| Divergenza tra regole Rust e store in memoria | Test Rust specchio di `memory.test.ts`, stessi nomi di scenario. |
| Path traversal via `relative_path` o id | Validazione + `canonicalize` in Rust, test dedicati; scope dell'asset protocol limitato a `sessions/*/uploads/**` e `sessions/*/workspace/**`. |
| Rigenera/modifica lasciano contesto vecchio in pi | Invariante e riallineamento di T4, testati con pi simulato. |
| Schema da cambiare (FTS5, progetti, automazioni) | Migrazioni numerate con `user_version` fin dalla v1. |

## Verifica end-to-end

- `cargo test` in `src-tauri/` (store, files, session; spike T0 con il binario pi scaricato).
- `pnpm --filter ui lint && pnpm --filter ui test && pnpm --filter ui build`.
- `preview_start` `ui-dev` nel browser: l'app usa ancora lo store in memoria, baseline invariate.
- `pnpm tauri dev` con una chiave provider:
  1. due chat, una in una cartella, una rinominata e preferita; allegare un `.md` e un'immagine;
     chiedere al modello di citare il contenuto del `.md`;
  2. chiudere e riaprire l'app → sidebar, cartelle, transcript, chip, anteprima/download dal dock
     identici; domanda di seguito ("cosa ti avevo chiesto?") → il modello ricorda;
  3. modificare un vecchio messaggio (ramo) e rigenerare l'ultima risposta → il navigatore dei rami
     funziona dopo il riavvio e il modello non vede lo scambio scartato;
  4. eliminare la chat → spariscono riga e cartella `sessions/<id>/`.
- Grep "niente rumore" di `PLAN.md` § Verifica: nessun `fetch(`, nessun comando Tauri senza
  chiamante, nessuna funzione di `@/data` senza chiamante.

## Esito (T0–T6, 2026-12-15)

Implementato su `UI` (commit T0–T5 + T6). Deviazioni dal piano e limiti noti, rispetto al codice reale:

- **`files_upload`**: il mime arriva dall'header `x-file-mime` così com'è (il nome è percent-decodificato,
  il mime no); Rust non lo decodifica né lo verifica, e usa `guess_mime` per estensione solo se manca.
  `guess_mime` è una tabella piccola (testo, markdown, csv, json, html, pdf, immagini): un `.ts` nel
  listing esce `application/octet-stream`, mentre il browser lo riporta come `video/mp2t`. Il composer
  decide con l'estensione (`isAttachableText`), non col mime.
- **`downloadUrl`** (sincrono) torna `null` finché l'adapter non conosce cartella dati e `session_dir` della
  chat: li carica `listUploads`/`listFiles`/`upload` (`prime`). Prima di un listing in sessione il link
  non c'è; un errore di `prime` è silenzioso e disabilita solo anteprima e download.
- **Progresso upload** solo 0 → 1: `invoke` non emette eventi di avanzamento, l'intero file è una chiamata IPC.
- **Allegati testo**: limite 1 MB (`MAX_TEXT_BYTES`), immagini 8 MB; PDF e Office rifiutati con messaggio
  dedicato finché non esiste `aion-extract`.
- **Ripiego di T0** (riavvio di pi per chat) non necessario: `switch_session` imposta la `cwd` dei tool.
- **Da verificare con una chiave provider**: `fork(entryId)` e `get_fork_messages` (T0 3b e 4), da cui
  dipendono rami, rigenera e riallineamento di `session-sync.ts`.
- **Windows non verificato**: percorsi, `canonicalize` (prefisso `\\?\`), asset protocol e confronto dei
  percorsi di sessione sono provati solo su macOS.
- **Fuori scope, invariato**: FTS5, chat in parallelo (un processo, lock single-turn).
- **Grep "niente rumore"**: un solo `fetch(` (`CodeArtifactBlock.tsx`, contenuto di un artifact, non rete
  verso origini sentinella); ogni comando di `generate_handler!` ha un chiamante in `shell/ipc.ts`,
  `pi/client.ts` o `pi/shell.ts`. Metodi di porto senza chiamante fuori dagli adapter: `FilesPort.toolLedger`,
  `ConversationsPort.patchTimeline`, `ChatPort.activeConversationIds` (e `upsertMessage` solo da `pi/chat.ts`):
  lasciati, da valutare in Fase 7.

### Verifica manuale (`pnpm tauri dev`, con una chiave provider)

1. Due chat (una in una cartella, una rinominata); allegare un `.md` e un'immagine; chiedere al modello
   di citare il contenuto del `.md`.
2. Chiudere e riaprire l'app: sidebar, cartelle, transcript, chip, anteprima e download dal dock identici;
   "cosa ti avevo chiesto?" → il modello ricorda (chat che ricorda dopo il riavvio).
3. Rigenera l'ultima risposta; modifica un vecchio messaggio (nuovo ramo): il navigatore dei rami funziona
   anche dopo il riavvio e il modello non vede lo scambio scartato.
4. Elimina la chat: spariscono la riga e la cartella `sessions/<id>/` (se nessun ramo la usa; un ramo toglie solo il suo `.jsonl`).
5. Allegato `.md` su una chat nuova: il file è in `sessions/<id>/uploads/<uuid>/` e il prompt cita il percorso assoluto.

## Revisione del layout (2026-12-15)

Il layout originale della Fase 6 divideva i dati di una chat in due alberi: `sessions/<id>.jsonl` (contesto di pi)
e `files/<files_dir>/` (upload e file dell'agente). È stato sostituito da **una cartella per chat radice**:

```
<data>/sessions/<session_dir>/        session_dir = id della chat radice (condiviso dai rami)
  uploads/<uuid>/<nome>               file caricati dall'utente
  workspace/                          cwd di pi: file scritti dall'agente
  .pi/<id chat>.jsonl                 contesto di pi, uno per chat (radice e rami)
<data>/sessions/_pi/                  area di transito: PI_CODING_AGENT_SESSION_DIR, dove pi scrive i file di `fork`
<data>/sessions/_debug/               cwd della pagina di debug
```

**Perché.**

- Coerenza con AION Agents (`data/sessions/<id>/{uploads,workspace,...}`): stessi nomi e stessa idea.
- Cancellare, esportare o ispezionare una chat è una sola cartella; prima erano due alberi e la cancellazione doveva
  verificare "nessun'altra chat usa più la cartella file".
- I progetti si annidano da soli in `projects/<slug>/sessions/<id>/`.
- Un bug esistente sparisce: l'agente scriveva nella radice della cartella, ma il dock classifica Output e Script solo per
  i file con prefisso `workspace/`; ora l'elenco `workspace` restituisce quel prefisso.

**Cosa è cambiato (commit `layout T1`–`T8` su `UI`).**

| Passo | Contenuto |
| --- | --- |
| T1 | `src-tauri/src/layout.rs`: unico punto che conosce i percorsi; id validati con `is_safe_id`, `_pi` e `_debug` rifiutati come id di chat (anche senza distinguere maiuscole, per macOS e Windows). |
| T2 | `files.rs` sul nuovo layout; `read_file` accetta solo `uploads/` e `workspace/`, mai `.pi/`; pulizia delle cartelle orfane in `sessions/`. |
| T3 | `session.rs`: `cwd` = `workspace/`, `.jsonl` in `.pi/`; `set_session` sposta il file di `fork` da `_pi/` a `.pi/` e `conv_set_session` restituisce il percorso finale. Una chat può agganciare solo file della `.pi/` della propria cartella radice. |
| T4 | Cancellazione a cascata: un ramo toglie il suo `.jsonl`; l'ultima chat toglie tutta la cartella. Tutto confinato sotto `sessions/`; un symlink viene scollegato, mai seguito. |
| T5 | `pi.rs`: `PI_CODING_AGENT_SESSION_DIR` = `sessions/_pi/`, debug in `sessions/_debug/`; asset protocol limitato a `uploads/` e `workspace/`. |
| T6 | UI: URL degli asset su `sessions/<dir>/…`, `switch_session` sul percorso restituito da `conv_set_session`, upload citati a pi con percorso assoluto. |
| T7 | Schema v2: `files_dir` → `session_dir`; **reset** di `messages` e `conversations` (le cartelle dell'utente restano), per scelta di prodotto: niente migrazione dei dati, perché l'intestazione dei vecchi `.jsonl` contiene la `cwd` vecchia. Una sola volta la shell toglie `files/` e i `.jsonl` piatti. |
| T8 | Questa documentazione. |

### Da verificare a mano (spike T0 non completato)

Due comportamenti di pi non sono stati provati con il binario reale. Servono `pnpm tauri dev` e una chiave provider.

1. **`read` con percorso assoluto fuori dalla `cwd`.** Gli upload sono in `sessions/<dir>/uploads/…`, fuori da `workspace/`.
   Passi: nuova chat, allegare un `.md`, chiedere di citarne il contenuto. Se pi rifiuta il percorso, alternative: percorso
   relativo `../uploads/…` oppure copiare gli upload in `workspace/`.
2. **Dove pi scrive il file di `fork`.** (Verificato: in `_pi/`, e solo se la sessione contiene una risposta; test
   `regenerating_rewinds_the_session_and_keeps_the_chat` in `pi.rs`.) Passi: chat con due scambi, modificare il primo messaggio (nuovo ramo), poi
   `ls sessions/_pi sessions/<dir>/.pi` per vedere dove compare il nuovo `.jsonl`; inviare un messaggio nel ramo e controllare
   che `get_state.sessionFile` coincida con il file in `.pi/` (cioè che `switch_session` funzioni dopo lo spostamento da
   `_pi/`). `set_session` accetta entrambi i casi (file in `_pi/` o già in `.pi/`), quindi il codice non dipende dall'esito.
