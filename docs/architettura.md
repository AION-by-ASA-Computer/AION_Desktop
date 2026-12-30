# AION Desktop — Documento di architettura

Dec 14, 2026 · @Luca

## Sintesi

AION Desktop è un'app installabile (Windows, macOS e Linux, su processori x64 e ARM64) che fa girare un assistente AION in locale, senza bisogno di alcun server. È fatta di tre pezzi:

- una shell **Tauri 2** in Rust, che gestisce finestra, tray, processi e segreti;
- **[pi](https://github.com/earendil-works/pi)** (Earendil, licenza MIT) come unico backend: interroga i modelli LLM e gestisce skill e server MCP;
- una UI React costruita con i **componenti di chat-ui**, presi da una versione fissata di AION\_Agents.

Come su AION Agent, ognuno si crea i propri agenti (profili): istruzioni, skill, server MCP e modello. Al primo avvio l'app crea un ambiente Python locale per gli strumenti che ne hanno bisogno, come l'estrazione dei documenti. I modelli sono API esterne con la chiave dell'utente oppure modelli locali, scaricati e avviati dall'app.

Il login con un'istanza AION aziendale è facoltativo e c'è dalla prima versione, con SSO, nome utente e password, e 2FA. Chi lo fa trova anche chat e agenti della sua azienda. Admin UI, WhatsApp e Telegram non entreranno mai nel desktop.

La prima release porta in locale anche le funzioni che AION ha sul server: memoria a lungo termine (Mnemos), apprendimento delle skill (Hermes), progetti e automazioni. Comprende inoltre telemetria facoltativa e fine-tuning dei modelli locali sui PC con una GPU adatta. Tutto gira su pi e sulla shell: il backend Python di AION non entra nel desktop.

### Decisioni prese

| # | Decisione | Conseguenza |
| --- | --- | --- |
| 1 | Repository **pubblico** (`AION-by-ASA-Computer/AION_Desktop`), e così resta: installer e aggiornamenti stanno nelle sue GitHub Releases. pi è l'unico backend (LLM, skill, MCP). AION\_Agents si integra a una versione fissata solo per i componenti UI | Nessun segreto, dato di clienti o piano riservato può stare nel repository. Nessuna modifica al repository AION\_Agents, salvo il login desktop via browser, che esiste già nella PR #135 di AION\_Agents, aperta e non ancora unita (vedi Login). Il backend Python di AION non entra nel desktop: le sue funzioni si rifanno come estensioni di pi |
| 2 | Ambiente Python creato al primo avvio | Installer piccolo; serve internet al primo avvio |
| 3 | Shell Tauri | Motore web del sistema, nessun Chromium incluso |
| 4 | Modelli locali installabili e avviabili | Schermate Modelli e motore llama-server nella prima release (decisione 9) |
| 5 | Estrazione dei documenti con pacchetti il più possibile open source | MarkItDown, pdfminer.six e pypdfium2 (MIT, BSD, Apache). Unica eccezione: l'estrattore dei PDF caricati in chat usa pymupdf4llm e pymupdf (AGPL-3.0), scaricati da uv al primo uso e non inclusi nell'app (vedi Estrazione dei documenti) |
| 6 | Admin UI, WhatsApp e Telegram esclusi per sempre | Nessuna schermata di amministrazione né canale di messaggistica. La gestione resta nel pannello web dell'istanza AION |
| 7 | Login facoltativo con un'istanza AION remota fin dalla prima versione: SSO, nome utente e password, 2FA | Tutti i metodi passano dalla pagina di login web dell'istanza, aperta nel browser di sistema, con PKCE e ritorno su loopback (`/auth/desktop/*`). Il server lo supporta con la PR #135, da unire (vedi Login) |
| 8 | Profili come su AION Agent: ognuno si crea i propri agenti | Editor dei profili di chat-ui portato nel desktop; le istruzioni arrivano a pi con l'estensione `aion-prompt` |
| 9 | Tutti i vecchi non-obiettivi entrano nella prima release: memoria, Hermes, progetti, automazioni, motore dei modelli locali, SSO Google, telemetria, fine-tuning | Perimetro molto più ampio e roadmap più lunga (vedi Roadmap). Componenti pesanti scaricati solo su richiesta |

### Obiettivi

- **Autonomia totale**: si installa ed è usabile da chiunque, senza azienda, istanza AION online o account. Il login è facoltativo.
- **Agenti personali**: ognuno crea i propri agenti, con gli stessi campi dei profili privati di AION Agent.
- **Leggerezza**: deve girare bene su PC Windows comuni (8–16 GB di RAM). Obiettivo indicativo: meno di 250 MB complessivi con la finestra aperta e modello remoto, meno di 30 MB in tray. Modelli locali e fine-tuning si scaricano solo se l'utente li attiva.
- **LLM a scelta**: provider esterni con chiave API dell'utente, oppure modelli locali scaricati e avviati dall'app.
- **Funzioni di AION in locale**: memoria a lungo termine, skill imparate dall'uso, progetti e automazioni, senza server.
- **Modelli su misura**: fine-tuning LoRA di modelli locali con i dati dell'utente, sui PC con GPU NVIDIA o Mac Apple Silicon.
- **Nessun obbligo di aprire il codice**: il repository è pubblico ma non ha ancora una licenza (manca il file `LICENSE`), e il prodotto non è offerto come open source. Usa pi (MIT) e i componenti UI di AION\_Agents (Apache-2.0), che lo permettono. La licenza del progetto è una decisione aperta (vedi [Decisione aperta](#decisione-aperta-licenza-del-progetto-e-pymupdf)).
- **Collegamento all'azienda**: chi ha un account su un'istanza AION accede con SSO, oppure con password e 2FA, e usa anche chat e agenti aziendali nella stessa UI.

### Vincoli

- Tutto il codice del desktop sta nel repository pubblico `AION_Desktop`. Nel repository AION\_Agents non si scrive nulla: niente codice, PR, piani o segreti del desktop. Nessun segreto sta nemmeno in `AION_Desktop`, che è pubblico: chiavi e token solo nel portachiavi del sistema e nei secret di GitHub. Unica eccezione: il login desktop via browser, già scritto da un collega nella PR #135 e da unire (vedi Login).
- AION\_Agents si legge a un tag fissato e non si modifica. Gli adattamenti stanno in `AION_Desktop` (`ui/src/shims/` e `ui/src/backend/`).
- pi è una dipendenza esterna fissata a una versione esatta. Non lo si modifica: lo si configura e lo si estende con le sue estensioni.
- Le dipendenze ridistribuite o scaricate dall'app devono avere licenze compatibili con un prodotto chiuso (vedi Licenze). Unica eccezione deliberata: pymupdf4llm e pymupdf, solo per l'estrattore dei PDF caricati in chat (vedi Estrazione dei documenti).

### Esclusi per sempre

- **Admin UI**: utenti, gruppi, permessi, configurazione SSO e 2FA, connettori e impostazioni si gestiscono nel pannello web dell'istanza AION.
- **Canali WhatsApp e Telegram**, sia in locale sia nello spazio Azienda.

### Ex non-obiettivi, ora nella prima release

| Funzione | Come si realizza | Sezione |
| --- | --- | --- |
| Memoria a lungo termine (Mnemos) | Estensione di pi `aion-memory` con SQLite locale | Funzioni di AION in locale |
| Apprendimento delle skill (Hermes) | Estensione di pi `aion-learning` che scrive skill in formato `SKILL.md` | Funzioni di AION in locale |
| Progetti | Cartelle locali con istruzioni, documenti e memoria del progetto | Funzioni di AION in locale |
| Automazioni | Pianificatore nella shell che avvia pi senza finestra | Funzioni di AION in locale |
| Download e avvio dei modelli locali | llama-server gestito dalla shell | Modelli LLM |
| SSO Google | Login nel browser di sistema con PKCE, come gli altri metodi (PR #135) | Login con un'istanza AION |
| Telemetria | Facoltativa, senza contenuti, via OpenTelemetry | Telemetria |
| Fine-tuning | LoRA in un ambiente Python separato, scaricato su richiesta, poi esportato in GGUF | Fine-tuning dei modelli locali |

Nessun non-obiettivo resta per la prima release. Restano solo gli esclusi per sempre.

## Punto di partenza e misure

Il backend Python attuale pesa **371 MB di RAM solo per gli import**, e da solo LiteLLM ne vale 250. Per questo il desktop non lo usa: il backend locale è pi. Misure prese il 2026-12-14 su macOS.

### Backend Python di AION (Python 3.13.11)

| Modulo importato | RAM (MB) | Tempo (s) | Nota |
| --- | --- | --- | --- |
| `src.api.main` (backend completo) | 371 | 6,9 | Tutti i router, telemetria, canali |
| `src.api.v1` | 337 | 3,9 | 4.981 moduli, porta con sé litellm, opentelemetry, opik |
| `litellm` | 250 | 1,8 | Principale responsabile del peso |

### pi (Node.js 22.13.1, pi 1.10.0)

| Elemento | Valore | Nota |
| --- | --- | --- |
| Node.js a vuoto | 38 MB | Costo fisso del runtime |
| `@earendil-works/pi-ai` importato | 56 MB, 32 ms | API unificata per tutti i provider, al posto di litellm |
| `@earendil-works/pi-agent-core` importato | 57 MB, 25 ms | Ciclo dell'agente con chiamata dei tool |
| Eseguibile ufficiale `pi` (compilato con Bun) | 45–59 MB compresso | Windows x64: 59 MB |

La RAM del processo `pi --mode rpc` completo non è stata misurata, perché richiede Node 22.19 o più recente. È la prima misura del prototipo.

### Frontend chat-ui (AION\_Agents, commit `c860fcd` di main)

- Next 16.4.5 e React 19.2.4. Circa 60k righe: `lib/` 20.586, `components/chat/` 12.788.
- `ChatWorkspace.tsx` ha **6.653 righe** e importa direttamente `next/navigation`, `next/link`, `next/dynamic` e `rehype-katex`.
- Il legame con Next è contenuto: 26 import (link ×13, navigation ×11, dynamic ×2) in 20 file.
- Lo stato della chat passa da `lib/sse/reducer.ts` e `lib/sse/types.ts`, senza React né Next. I componenti importano il client soprattutto da `@/lib/api/aion` (20 import) e i tipi da `@/lib/sse/types` (13).
- Tutto il codice usa l'alias `@/*`, risolto dalla radice di chat-ui.
- mermaid e shiki sono già caricati con import dinamico. `react-pdf` e `recharts` sono statici. Non c'è virtualizzazione delle liste e ci sono circa 10 `setInterval` di polling.

## Architettura generale

AION Desktop è composto da processi locali coordinati dalla shell Tauri. Solo la shell è sempre attiva; gli altri partono quando servono.

&#91;embedded content: processi di AION Desktop e chi chiama chi\]

La UI parla solo con la shell, tramite l'IPC di Tauri. La shell controlla pi in modalità RPC e gli inoltra prompt e risposte. pi chiama i provider LLM e i server MCP. Non c'è nessun server HTTP locale: nessuna porta aperta, nessun token locale da proteggere. Le eccezioni sono due:
- il login: per pochi secondi la shell ascolta su `127.0.0.1` per ricevere il codice monouso (vedi Login);
- il server MCP del browser dell'agente (server `browser` del plugin integrato `aion`): la shell ascolta in HTTP solo su `127.0.0.1`, porta casuale, e pi ci arriva con l'estensione `aion-mcp` come per ogni server dei plugin. Ogni richiesta porta un token casuale generato a ogni avvio, che `mcp_bridge.rs` passa a pi insieme all'indirizzo (mai in un file); le richieste con `Origin` o con un `Host` diverso dall'indirizzo locale sono rifiutate (difesa dal DNS rebinding). Dettagli in `docs/piano-browser-integrato.md` e `src-tauri/src/browser/mcp.rs`. Solo se l'utente ha fatto il login, la shell parla anche con l'istanza AION remota via HTTPS.
- il relay MCP di Gmail (plugin `aion-gmail`, `src-tauri/src/connectors/`): stesse protezioni (`127.0.0.1`, porta casuale, token per avvio). Inoltra le chiamate al server di Google con il token dell'utente, che resta nella shell, e mostra nella chat le approvazioni chieste da Google (scheda `ConnectorApproval`). L'accesso OAuth (PKCE, loopback) di Gmail e Microsoft 365 lo fa la shell con l'app creata dall'azienda; token e client secret stanno solo nel portachiavi. Eccezione: il server Microsoft 365 è un processo locale avviato da pi e riceve il token Graph (sola lettura) nel suo ambiente, quindi pi lo vede;

| Processo | Tecnologia | Quando è attivo | Ruolo |
| --- | --- | --- | --- |
| Shell | Rust (Tauri 2) | Sempre, anche in tray | Finestra, tray, ciclo di vita di pi, indice delle chat, pianificatore delle automazioni, ambiente Python, aggiornamenti, telemetria, segreti nel portachiavi |
| WebView | WebView2 / WKWebView / WebKitGTK | Solo con la finestra aperta | UI React + Vite servita da file locali |
| pi | Eseguibile ufficiale compilato con Bun, `pi --mode rpc` | Una istanza per conversazione attiva | Chiamate ai modelli, ciclo dell'agente, skill, client MCP, sessioni |
| Server MCP | Python (ambiente locale), Node o remoti HTTP | Solo quando un tool li chiede | Estrazione documenti e altri tool |
| llama-server | C++ (llama.cpp) | Solo con un modello locale in uso | Modelli locali di chat e di embedding |
| Addestramento | Python (ambiente di fine-tuning) | Solo durante un fine-tuning | LoRA ed esportazione in GGUF |
| Istanza AION remota | Server dell'azienda (non sul PC) | Solo dopo il login | Login, chat e agenti dello spazio Azienda |

### Flussi principali

1. **Avvio**: la shell apre la WebView e controlla lo stato dell'ambiente Python. La chat è usabile subito, anche mentre l'ambiente si prepara.
2. **Chat**: la UI invia il prompt alla shell. La shell avvia `pi --mode rpc` con la sessione e il profilo della conversazione, oppure riusa il processo già attivo, e gli scrive il comando `prompt`. Gli eventi di pi (testo, tool, fine del turno) tornano alla UI come eventi Tauri.
3. **Chiavi dei modelli remoti**: ogni connessione (OpenAI, Anthropic, Gemini, compatibile OpenAI) ha una voce `remote:<id>` nel portachiavi; la shell le legge e le passa a pi come variabili d'ambiente `AION_REMOTE_KEY_<ID>` (l'`id` è generato dalla shell). Non finiscono mai in `auth.json`, in `models.json` (che contiene solo `${AION_REMOTE_KEY_<ID>}`) né su disco.
4. **Tool che chiedono conferma**: l'estensione `aion-permissions` ferma il tool e chiede alla shell, che decide secondo i permessi della chat. Se serve una conferma, la richiesta arriva alla UI, che mostra una card di approvazione e rimanda la risposta (vedi Permessi dell'agente).
5. **Memoria e skill**: prima di ogni turno l'estensione `aion-memory` aggiunge al contesto i ricordi pertinenti. Dopo il turno estrae le note nuove, e `aion-learning` valuta se trarne una skill.
6. **Automazioni**: all'ora prevista la shell avvia un pi dedicato e senza finestra con il profilo e il prompt dell'automazione, salva la chat e manda una notifica (vedi Automazioni).
7. **Spazio Azienda (dopo il login)**: la UI usa il client originale di chat-ui verso l'istanza AION. Le chiamate passano dalla shell, che aggiunge il token (vedi Login con un'istanza AION).

### Dove stanno i dati

Tutto sta nella cartella dati dell'utente, che Tauri nomina con il bundle identifier (`identifier` in `tauri.conf.json`, oggi `com.aion-asa.desktop`): `%APPDATA%\com.aion-asa.desktop` su Windows, `~/Library/Application Support/com.aion-asa.desktop` su macOS.

| Dato | Posizione | Formato |
| --- | --- | --- |
| Contesto del modello | `sessions/<radice>/.pi/<conversazione>.jsonl` | File JSONL di pi, uno per conversazione. La radice e ogni suo ramo stanno nella stessa cartella `sessions/<radice>/`; il file di un ramo nasce dal `fork` di pi, che lo scrive in `sessions/_pi/` (`PI_CODING_AGENT_SESSION_DIR`), e la shell lo sposta in `.pi/` (`conv_set_session`). Il file nasce alla prima chat, non all'avvio. La WebView non può raggiungere `.pi/` |
| Indice delle chat | `index.db` | SQLite (WAL, migrazioni numerate con `PRAGMA user_version`), gestito dalla shell: tabelle `conversations`, `messages` (timeline della UI), `folders`, `projects`. Nessun FTS5 per ora: la ricerca resta sui titoli lato client; FTS5 arriverà con una migrazione |
| Configurazione di pi | `pi/` (`PI_CODING_AGENT_DIR`) | Impostazioni, estensioni di AION (`mcp.json` non si usa: i server arrivano dai plugin). In `pi/aion/` stanno i file che la shell scrive prima di ogni turno: `active-instructions.md`, `active-plugins.json`, `attached-folders.json`, `active-project.json` e `active-side-thread.md`. I processi dei thread hanno copie proprie in `pi/aion-side/<n>/` |
| Plugin e skill | `plugins/` | `installed.json` (id, versione, origine, SHA-256), `aion/` (plugin incluso nell'app, riscritto a ogni avvio), `personal/skills/<nome>/` (skill create dall'utente), `<id>/` (plugin importati, formato Claude), `.staging/` (import in attesa di conferma, svuotata all'avvio) |
| Profili (agenti) | `agents/<slug>/` | `agent.json` (nome, descrizione, `plugins`, `color`, `symbol`; in seguito server MCP, tool, modello) e `SOUL.md` (istruzioni). `agent.json` conserva i campi che non conosce |
| File caricati e generati | `sessions/<radice>/uploads/<uuid>/<nome>` e `sessions/<radice>/workspace/` | `workspace/` è la cartella di lavoro di pi (`cwd` scritta nell'intestazione della sessione) e contiene i file scritti dall'agente; `uploads/` quelli caricati dall'utente. I rami condividono la cartella della conversazione radice. Anteprima e download via asset protocol con scope `$APPDATA/sessions/*/uploads/**` e `$APPDATA/sessions/*/workspace/**` |
| Cartella riservata | `sessions/_pi/` | Area di transito dei file creati dal `fork` di pi e `cwd` di avvio di pi, finché non si apre una chat. Nessuna chat può usare questo nome come cartella |
| Memoria | `memory.db` | SQLite con FTS5 ed embedding: note e riassunti, per ambito personale o di progetto |
| Skill imparate | `plugins/learned/skills/` (previsto) | Cartelle `SKILL.md` scritte da `aion-learning`, come plugin `learned` con le stesse regole degli altri |
| Progetti | Cartella scelta dall'utente (di default `~/Documents/AION/<nome>/`), **fuori** dalla cartella dati | File dell'utente e dell'agente nella cartella; in `<cartella>/.aion/` `project.json` (`{id, version}`), `SOUL.md` (istruzioni) e `derived/<hash>/` (testo estratto dai PDF). Nome, descrizione e percorso in `index.db` (`projects`); le chat del progetto restano in `sessions/<radice>/` con `conversations.project_id` |
| Automazioni | `index.db` (schema v6) | Tabelle `automations` (pianificazioni, con i campi di `scheduled_jobs` di AION più `permission_mode`, `pause_reason`, `next_run_at`) e `automation_runs` (storico: `trigger`, `status`, chat, errore, anteprima della risposta). Durante un'esecuzione i file di pi stanno in `pi/aion-runs/<run_id>/`, rimossi alla fine |
| Ambiente Python | `python/` | Creato da uv: `uv-python/` (CPython), `uv-cache/`, `shared-env/` (set base condiviso, in sola lettura) e `shared-constraints.txt`. Ogni chat ha poi la sua `sessions/<radice>/.venv/`, creata al primo comando; vedi [piano-sandbox-agente.md](piano-sandbox-agente.md) |
| Modelli locali | Cartella separata e configurabile | GGUF; pesi safetensors e adattatori LoRA per il fine-tuning |
| Ambiente di fine-tuning | `python-train/` | Ambiente separato, scaricato solo se l'utente attiva il fine-tuning |
| Chiavi API e token dell'istanza AION | Portachiavi di sistema | Windows Credential Manager, Keychain di macOS, Secret Service su Linux |

**Chi possiede cosa.** Le regole dei dati stanno in Rust, dove stanno i dati: titolo dal primo messaggio, limiti sulle cartelle, informazioni sui rami, cancellazione a cascata (eliminare un ramo toglie la riga e il suo `.jsonl` in `.pi/`; eliminare l'ultima chat che usa `sessions/<radice>/` toglie l'intera cartella: upload, file generati e contesto), validazione dei percorsi (`canonicalize` sotto la cartella della chat, nomi riservati rifiutati). L'adapter TypeScript (`ui/src/data/adapters/shell/`) è un involucro sottile di `invoke`. La timeline della UI (card di approvazione, artifact, stati) sta in SQLite e non si ricostruisce dal JSONL di pi, che tiene solo il contesto del modello. Lo store in memoria (`adapters/store/`) resta come ripiego quando l'app gira fuori da Tauri (anteprima nel browser, test). All'avvio la shell rimuove le cartelle in `sessions/` senza conversazione e più vecchie di 24 ore (upload in chat mai inviate), salvo `_pi/`. Lo schema dell'indice è alla v3, che aggiunge la tabella `projects` e le colonne `project_id` di `conversations` e `folders` (vedi Progetti). La v2 ha azzerato le chat del vecchio layout (`files/<radice>/` e `sessions/<id>.jsonl`, senza migrazione dei dati, per scelta di prodotto) e ha rinominato `conversations.files_dir` in `session_dir`; una sola volta la shell ha poi tolto dal disco il vecchio `files/` e i `.jsonl` piatti.

**Rielaborare e rami.** pi scrive il file creato da `fork` in `sessions/_pi/` e la shell lo sposta in `sessions/<radice>/.pi/`. Se il `fork` parte dal primo messaggio (rielabora la prima risposta, o ramo che lo modifica) la nuova sessione è vuota: pi ne dichiara il percorso ma non scrive il file finché non c'è una risposta. In quel caso `set_session` crea per la chat una sessione vuota. Il test `regenerating_an_exchange_rewinds_the_real_pi` (`pi.rs`) prova con pi reale entrambi i casi e la riapertura della chat dal file.

**Da verificare a mano (layout `sessions/<radice>/`).** Un comportamento di pi non è stato provato. Servono un `pnpm tauri dev` e una chiave provider; se fallisce, gli allegati non funzionano.

- **`read` con percorso assoluto fuori dalla `cwd`.** Gli upload stanno in `sessions/<radice>/uploads/…`, accanto alla `cwd` (`workspace/`), e il prompt li cita con il percorso assoluto. Passi: allegare un `.md` a una chat nuova e chiedere di citarne il contenuto; se pi non lo legge, provare in una chat di prova a farsi leggere `../uploads/<uuid>/<nome>` e, in caso, decidere se citare il percorso relativo o se copiare gli upload in `workspace/`.

## Shell Tauri: RAM, tray, processi, installer, aggiornamenti

La shell è Tauri 2, perché usa il motore web già presente nel sistema invece di includerne uno. Su Windows 10/11 è WebView2, già installato e condiviso con Edge e Teams.

### Perché Tauri e non Electron o UI nativa

| Opzione | Costo fisso del motore | Installer | Riuso della UI React | Valutazione |
| --- | --- | --- | --- | --- |
| Tauri 2 | Basso: WebView2 condiviso con il sistema | \~5–15 MB senza backend | Completo | **Scelta** |
| Electron | Alto: un Chromium completo per app | \~80–120 MB | Completo | Scartato per la RAM |
| UI nativa (WinUI, Qt, Flutter) | Minimo | Variabile | Nessuno, UI da riscrivere | Scartato per il costo |

Nella RAM conta poco il motore e molto la pagina: DOM, JavaScript e liste lunghe. Un esempio pubblico è il nuovo Teams, passato da Electron a WebView2 dichiarando circa metà della memoria. Per questo la leggerezza dipende anche dal frontend (vedi Frontend desktop).

### Tray e consumo a riposo

Chiudendo la finestra l'app resta nell'area di notifica solo se serve (`src-tauri/src/lifecycle.rs`), altrimenti esce:

- **Un'automazione è attiva**, perché il pianificatore gira nell'app.
- **C'è un lavoro in corso**: un turno, dall'invio al salvataggio della risposta, o l'esecuzione di un'automazione. pi si dichiara occupato solo nella parte centrale del turno, quindi è la UI a dire alla shell quanti turni ha in corso (`ui/src/shell/background-work.ts`, comando `turns_running`). La prima volta una notifica spiega che AION continua in background. A lavoro finito l'app non esce da sola: la notifica deve poter riaprire la chat.

«Esci» nel menu del tray ferma tutto e, se c'è un lavoro in corso, chiede prima conferma. I testi della shell arrivano dalla UI nella sua lingua (`shell_texts_set`). Il lavoro non sopravvive all'uscita, allo spegnimento o alla sospensione del PC. Con l'app nel tray l'agente non fa domande: decide e riporta le scelte alla fine (vedi `aion-ask`). Una domanda già aperta alla chiusura scade invece dopo i soliti 5 minuti, e le richieste di permesso aspettano l'utente.

Risparmio di memoria a finestra nascosta (obiettivo, non ancora realizzato), su due livelli:

1. **Finestra nascosta**: si imposta `MemoryUsageTargetLevel` di WebView2 su Low. Il motore libera cache e memoria non essenziale, ma la pagina resta viva per una riapertura immediata.
2. **Finestra distrutta dopo un periodo di inattività**: resta solo il processo Rust (circa 10 MB). I processi pi senza turni in corso vengono chiusi. Riaprendo, la UI si ricarica in circa un secondo.

### Ciclo di vita di pi

- **Corsie (`main`, `side-1`…`side-3`)**: un processo `pi --mode rpc` gestisce un turno alla volta, quindi la shell ne tiene più di uno (`src-tauri/src/lane.rs`, `pi.rs`). Al massimo 4 conversazioni, tra chat e thread, rispondono insieme. `main` è sempre attivo; una corsia laterale parte al primo turno che ne ha bisogno e si chiude dopo 5 minuti senza uso. Ognuna ha i propri file `active-*`, il proprio gate dei permessi e i propri eventi (`pi://record/side-N`, `pi://exit/side-N`); agent dir, sessioni e chiavi sono in comune.
- **Scelta della corsia** (`ui/src/data/adapters/pi/lanes.ts`): una conversazione torna sulla corsia che ha aperto la sua sessione, finché questa non passa ad altri. Una conversazione è aperta in una sola corsia, perché due processi sulla stessa sessione leggerebbero una copia vecchia. Altrimenti una chat prende `main` se è libero, poi una corsia laterale mai usata, poi quella ferma da più tempo; un thread usa solo le laterali. Chi usa una chat alla volta resta quindi su `main` e non avvia altri processi. Con 4 risposte in corso non c'è coda: l'invio successivo riceve un errore con «Riprova», che conserva testo, allegati e piano. Rigenera e modifica controllano prima se c'è posto (`ChatPort.busyReason`), così non cancellano una risposta che non potrebbero sostituire.
- **Sessioni**: prima di ogni prompt l'adapter chat porta pi sulla sessione della conversazione (`switch_session` sul file in `sessions/<radice>/.pi/`; la `cwd` dei tool, `sessions/<radice>/workspace/`, segue l'intestazione, verificato con pi 1.10.0). La sessione si riapre anche a percorso uguale se nel frattempo la corsia ha servito altri, se la `cwd` è cambiata o se il tentativo precedente è fallito (`session-sync.ts`). Dopo un `fork` la shell sposta il nuovo file da `sessions/_pi/` a `.pi/` e l'adapter fa `switch_session` sul percorso finale. Un ramo parte da un `fork` di pi sulla sessione del genitore; rigenera e modifica riallineano pi con `fork` sul messaggio utente in eccesso, così il modello non vede lo scambio scartato.
- **Limiti delle risposte in contemporanea**:
  - due chat dello stesso progetto, o una chat e un suo ramo, lavorano nella stessa cartella e possono modificare lo stesso file;
  - un modello locale serve di base una richiesta alla volta, quindi le risposte si accodano (opzione avanzata `parallel`);
  - le chat hanno schede separate ma un solo profilo del browser: due chat sullo stesso sito usano lo stesso account (login, uscita, carrello). Una chat e i suoi thread usano le stesse schede, quindi le loro azioni si accodano;
  - le conferme dei connettori compaiono nella chat aperta senza dire quale chat le ha chieste (da risolvere insieme alle notifiche). Quelle del browser compaiono nella loro chat, e nelle altre un avviso porta lì;
  - un pi inattivo occupa circa 95 MB (misurato su un Mac), quindi circa 400 MB con 4 corsie attive, più i server MCP stdio, che partono una volta per corsia.
- **Risorse comuni tra i processi**: il browser è uno, con un gruppo di schede per chat (`browser/session.rs`): le chiamate si accodano solo dentro la stessa chat e fermare un turno annulla solo le sue. `profile_activate` lega la corsia alla chat prima di ogni prompt; il pi di un'automazione dichiara la sua chat in un header. Il modello non può indicare una chat né vedere le schede delle altre. I token OAuth dei server MCP si rinnovano sotto un lucchetto (`pi/extensions/aion-mcp-lock.ts`), rileggendo prima il portachiavi: molti server accettano un refresh token una volta sola.
- **Processi temporanei**: «Migliora con l'AI» (vedi Profili) non usa i processi delle chat: occuperebbe il posto di una risposta e scriverebbe nella sessione di una chat. Avvia `pi --mode json --print --no-session` senza tool, estensioni, skill e MCP, con lo stesso ambiente e le stesse chiavi. La bozza passa da stdin, mai dagli argomenti, visibili agli altri programmi. Il processo finisce con la risposta, oppure viene terminato se l'utente ferma la scrittura o chiude l'app.
- **Obiettivo (ciclo di vita multi-processo)**: la shell è l'unica proprietaria dei processi pi. Ogni conversazione con un turno in corso o aperta di recente ha il suo processo `pi --mode rpc --session <file>`. Le corsie sono il primo passo: i processi sono già più di uno, ma in numero fisso e condivisi tra le conversazioni. Un processo inattivo da N minuti viene chiuso, e al massimo K processi restano vivi insieme (valori da fissare dopo la misura della RAM).
- Il protocollo RPC è JSONL su stdin e stdout. La shell divide i record solo su LF e correla le risposte con il campo `id`, come richiede la documentazione di pi.
- Variabili d'ambiente passate a ogni processo: `PI_OFFLINE=1` (nessuna chiamata a `pi.dev`), `PI_CODING_AGENT_DIR`, `PI_CODING_AGENT_SESSION_DIR`, le chiavi delle connessioni remote e il percorso dell'ambiente Python.
- Su Windows ogni figlio entra in un **Job Object** con `KILL_ON_JOB_CLOSE`: se la shell termina o va in crash, il sistema chiude anche pi e i server MCP che ha avviato. Niente processi orfani.
- **Istanza singola**: un secondo avvio porta in primo piano la finestra esistente (plugin single-instance di Tauri).
- Se un processo pi termina in modo anomalo, la shell lo riavvia sulla stessa sessione e la UI mostra un messaggio. I log vanno in una cartella diagnostica, esportabile con un clic.

### Installer

Il workflow `release.yml` costruisce **sei installer nativi** (nessuna compilazione incrociata) e li carica in una **bozza** di GitHub Release; una persona la controlla e la pubblica. Procedura completa, nomi dei file e prove ancora da fare: [rilascio.md](rilascio.md).

| Sistema | Installer | Note |
| --- | --- | --- |
| Windows x64 e ARM64 | NSIS `-setup.exe`, uno per architettura | Per utente (`currentUser`), senza diritti di amministratore, italiano e inglese; `webviewInstallMode` con bootstrapper incluso, per i rari PC senza WebView2 |
| macOS Apple Silicon e Intel | `.dmg`, uno per architettura | Separati perché pi (circa 100 MB) è un eseguibile per architettura. Versione minima macOS 13 |
| Linux x64 e ARM64 | `.AppImage` e `.deb` per ciascuna architettura | Compilati su Ubuntu 22.04 (anche ARM64, in un container) per girare sulle distribuzioni più diffuse |

- Contenuto: shell Tauri, eseguibile di pi, estensioni e skill di AION, `uv`, `THIRD_PARTY_NOTICES.txt`. Niente Python né pacchetti Python: i pacchetti dell'estrattore PDF si scaricano al primo uso.
- pi e uv si scaricano dai loro rilasci ufficiali e si verificano con dimensione e SHA-256 fissati (`pi/version.json`, `build/uv-version.json`) **prima** di essere estratti. Dopo la compilazione, il workflow apre l'installer finito e lancia pi e uv da dentro (`PI_OFFLINE=1`).
- **Firma del codice: prevista, non ancora attiva.** Finché non ci sono gli account Apple e Azure, gli installer sono non firmati (su macOS con firma ad hoc) e l'utente vede gli avvisi di Gatekeeper e SmartScreen; va bene per i test interni, non per i clienti. Quando i secret esistono i passi di firma partono da soli: macOS con Developer ID e notarizzazione, Windows con Azure Artifact Signing; pi, il suo codice nativo e uv si firmano **prima** del bundle. Vedi [rilascio.md](rilascio.md#firma-del-codice-passo-7-non-ancora-attiva).
- Windows: il tool `bash` di pi richiede Git for Windows, che l'installer non include (licenza GPL). Se manca, l'app mostra un avviso con il link e la chat funziona comunque.
- **Windows ARM64 e modelli locali**: il motore Strata non esiste per Windows ARM (né per Linux ARM64), quindi lì i modelli locali girano con llama.cpp su CPU. I provider online non cambiano.
- Fuori dalla prima release: pacchetto MSI per Intune e GPO (distribuzione aziendale), store, canale `beta`.

### Aggiornamenti

- Plugin updater di Tauri con firma **minisign**, gratuita e indipendente dai certificati Apple e Microsoft: l'app installa solo aggiornamenti firmati dalla chiave privata di AION. La chiave pubblica sta in `src-tauri/tauri.release.conf.json`; la privata nei secret di GitHub (più una copia sicura: se si perde, le app installate non si aggiornano più).
- Il manifest `latest.json` sta nelle GitHub Releases di questo repository pubblico, all'indirizzo `releases/latest/download/latest.json`. Lo scrive il workflow di rilascio, con un'entrata per ciascuna delle sei piattaforme.
- **Un solo canale.** `releases/latest` ignora le pre-release, quindi anche le versioni alpha si pubblicano come release normali `0.x`. I canali `stable` e `beta` non esistono.
- L'app controlla all'avvio e da Impostazioni; l'utente **conferma sempre** («Installa e riavvia») e non si installa mai durante un turno dell'agente. Prima si fermano pi e gli altri processi figli (su Windows `pi.exe` in uso bloccherebbe la sostituzione).
- Si aggiornano NSIS (Windows), l'app macOS e l'AppImage. Il `.deb` **non** si aggiorna da solo (i file sono del gestore dei pacchetti): l'app segnala la nuova versione e chiede di reinstallare il pacchetto.
- pi si aggiorna insieme all'app: la versione è quella fissata in `pi/version.json`. Il comando `pi update` non si usa.
- Su macOS, dopo un aggiornamento, il Portachiavi può chiedere di nuovo il permesso (da verificare con la prima release).
- In azienda l'aggiornamento automatico si potrà disattivare via policy (non ancora fatto).

### Plugin Tauri previsti

tray, single-instance e deep-link, autostart, updater, notification, clipboard, dialog, window-state, shell (per i processi figli), http (chiamate all'istanza AION dalla shell, senza vincoli CORS) e un plugin per il portachiavi di sistema.

## Backend: pi

pi è l'unico backend di AION Desktop. Si usa l'eseguibile ufficiale, alla versione fissata, in modalità RPC. Il codice di AION che gira dentro pi è fatto solo di **estensioni** TypeScript, **skill** e configurazione MCP, caricate con `--extension` e dalla cartella di configurazione.

### Perché pi

pi è il toolkit per agenti di Earendil: un monorepo TypeScript con licenza MIT, circa 127k stelle e rilasci frequenti (1.10.0 a dicembre 2026).

| Funzione | Cosa offre pi |
| --- | --- |
| Modelli LLM | `pi-ai`: OpenAI, Anthropic, Google Gemini e Vertex AI, Amazon Bedrock, Mistral, Groq, DeepSeek, xAI, OpenRouter e altri, più provider personalizzati compatibili OpenAI e llama.cpp |
| Agente | Ciclo con chiamata dei tool, streaming, livelli di ragionamento, compattazione automatica del contesto, ritentativi |
| Skill | Specifica Agent Skills: cartelle con `SKILL.md`, caricate solo quando servono |
| MCP | Client su stdio e HTTP, con OAuth, configurato in `mcp.json` |
| Sessioni | File JSONL con rami, fork e nomi |
| Integrazione | Modalità RPC su stdin e stdout, con un sotto-protocollo per le richieste di conferma |
| Estensioni | Eventi su ogni fase del turno, tool personalizzati, blocco o modifica delle chiamate ai tool |

Vantaggi:

- **Leggerezza**: `pi-ai` pesa 56 MB contro i 250 di LiteLLM.
- **Un solo eseguibile**: niente Node da installare e niente server da scrivere.
- **Windows nativo**: gira senza WSL. Con `bash` attivo su Windows serve Git Bash (da verificare).
- **Catena di fornitura curata**: dipendenze dirette fissate, lockfile verificato, installazioni con `--ignore-scripts`.
- **Licenza MIT**: si può includere in un prodotto chiuso citando la licenza.

### Cosa scrive AION dentro pi

| Pezzo | Tipo | Ruolo |
| --- | --- | --- |
| `aion-permissions` | Estensione | Intercetta l'evento `tool_call` e applica la decisione della shell: prosegue, chiede con una card (`ctx.ui.select`) o blocca. Sostituisce `bash` con lo stesso tool di pi senza le chiavi nell'ambiente (vedi Permessi dell'agente) |
| `aion-plan` | Estensione | Modalità Piano: con `/aion-plan mode plan` l'agente esplora brevemente in sola lettura (blocca i tool che modificano e, oltre 6 chiamate browser/MCP/bash per richiesta, anche l'esplorazione: evento `tool_call`) e propone un piano numerato, pubblicato alla UI come widget `aion-plan`. I comandi `/aion-plan update\|execute\|discard` modificano, approvano o scartano il piano; in esecuzione segue l'avanzamento dei passi. Si carica prima di `aion-permissions`, così una chiamata bloccata dal piano non apre mai la card dei permessi. Logica in `aion-plan-utils.ts` |
| `aion-charts` | Estensione | Grafici inline nella chat: registra il tool `render_chart` (line, area, bar, pie, scatter). Valida e normalizza i dati (`aion-charts-utils.ts`) e li restituisce in `details.chart`; `translate.ts` li trasforma nell'evento `chart` e `ChartBlock` li disegna. Il payload resta nel timeline salvato, quindi il grafico ricompare alla riapertura. Il tool è in `PI_TOOLS` e in `ALWAYS_ALLOWED` (solo disegno, nessuna card dei permessi) |
| `aion-ask` | Estensione | Domande all'utente: registra il tool `ask_user` (una o più domande con opzioni; la UI aggiunge sempre una casella di testo). La domanda viaggia come `ctx.ui.input("aion-question:<JSON>")`, `translate.ts` la trasforma nella card `QuestionCard` (più domande: una alla volta, risposte inviate insieme) e lo stesso turno prosegue con la risposta. Dopo 300 s senza risposta, o con «Salta», l'agente procede con un'ipotesi dichiarata. Con l'app nascosta nel tray la domanda non compare: a ogni chiamata l'estensione chiede alla shell se l'utente c'è (bus `aion-ask:presence`, a cui risponde `aion-permissions` con l'op `presence` del suo canale privato; `lifecycle::user_away`) e l'agente sceglie da solo, tralascia ciò che non si può annullare ed elenca le scelte nella risposta finale. Una finestra ridotta a icona non conta come assenza. I permessi non cambiano: li dà solo l'utente. Limite morbido di 4 domande per richiesta: oltre, il tool funziona ma il risultato dice all'agente di smettere. In modalità Piano non interrompe: `aion-plan` raccoglie le domande (bus `pi.events`) e le pubblica con il piano; `PlanQuestionsDialog` le pone a fine turno e il piano non si può eseguire finché l'utente non risponde (le risposte partono come messaggio in modalità Piano e l'agente aggiorna il piano). Nelle automazioni (`AION_UNATTENDED=1`) il tool non esiste e il prompt di sistema chiede di decidere da soli. Il tool è in `PI_TOOLS` e in `ALWAYS_ALLOWED` |
| `aion-context` | Estensione | Indicatore del contesto accanto al pulsante di invio: a ogni chiamata al modello, a ogni risposta e dopo un riassunto pubblica il widget `aion-context` con totale (misurato da pi), finestra dichiarata dal modello e suddivisione stimata per gruppo (istruzioni, plugin e skill, strumenti usati, conversazione, riassunto). Solo nomi e conteggi, mai testo. Il calcolo è in `aion-context-utils.ts`; `translate.ts` lo trasforma nel chunk `context_budget`, `ContextMeter` lo mostra e l'ultima lettura resta nei metadati della chat (`context_usage`). Nelle automazioni non fa nulla |
| `aion-prompt` | Estensione | Aggiunge al prompt di sistema le istruzioni dell'agente della chat, le cartelle allegate e, nelle chat di progetto, la sezione del progetto (evento `before_agent_start`). Previsti anche la lingua e la data |
| `aion-files` | Estensione | Tool per i file della chat: elenco, lettura e anteprima. Pubblica i file generati verso la UI |
| `aion-plugins` | Estensione | Mette nel prompt le skill dei plugin attivi per l'agente della chat (evento `before_agent_start`), al posto di quelle che pi scoprirebbe da solo |
| `run_skill_script` | Estensione | Previsto: esegue solo gli script delle skill installate, con l'ambiente Python dell'app e un limite di tempo, al posto di un `bash` generico. Per ora `bash` è già attivo e gli script delle skill girano con quello |
| Plugin `aion` | Plugin (skill) | Incluso nell'app (`pi/plugins/aion/`): istruzioni per i compiti tipici (file Office con una skill per formato: `docx`, `xlsx`, `pptx`; documenti lunghi, grafici, ricerca nei file), scritte da zero |
| `aion-memory` | Estensione | Memoria a lungo termine: richiamo prima del turno, estrazione dopo, tool `memory_search`, `memory_save` e `memory_forget` |
| `aion-learning` | Estensione | Hermes: trae skill dai turni riusciti, le unisce ai duplicati, le corregge e propone suggerimenti |
| `aion` → `browser` | Server MCP del plugin integrato | Tool del browser dell'agente (`mcp__browser__<tool>`: i server del plugin integrato tengono il nome breve, quelli dei plugin installati sono `mcp__plugin_<plugin>_<server>__<tool>` come in Claude Code; in chat si vedono come «Browser · Apri pagina», `ui/src/chat/lib/tool-names.ts`): lettura (`navigate`, `read`, `snapshot`, `screenshot`, `tabs`), gestione delle schede della chat (`tab`: apri, passa a, chiudi; al massimo 5) e azioni per riferimento (`click`, `type`, `select`, `press`, `scroll`, `wait`, `dialog`), serviti dalla shell (`browser/mcp.rs`), con la skill `browser` del plugin. Le regole (siti in sola lettura, conferme, password, elementi coperti da altri) le applica la shell, in ogni modalità di permessi; la conferma è una card sopra la chat. L'IT può spegnere il browser o limitarne i siti con una policy di macchina (`browser/managed.rs`: chiave `HKLM\SOFTWARE\Policies\AION\Desktop` o file `browser-policy.json`); le schede di una chat si chiudono dopo 15 minuti senza uso e si riaprono al bisogno; senza schede si chiude anche il browser. Con `handoff` l'agente passa il browser all'utente (login, CAPTCHA) e aspetta; l'utente può anche prendere il controllo dal pannello (`control.rs`). Il testo delle pagine arriva al modello marcato come non fidato. Vedi `docs/piano-browser-integrato.md` |
| `aion-gmail` → `gmail` | Server MCP remoto, via relay | Server ufficiale di Google; spento finché l'utente non lo attiva per un agente |
| `aion-microsoft-365` → `microsoft365` | Server MCP locale | `@softeria/ms-365-mcp-server` (MIT): di default scrive e invia le email dell'utente, legge le caselle condivise e il resto in sola lettura; `--no-delete` toglie le eliminazioni definitive (i tool che scrivono chiedono conferma secondo la chat e la regola del plugin); spento finché l'utente non lo attiva per un agente |
| `aion-project` | Estensione | Nelle chat di progetto aggiunge istruzioni ed elenco dei documenti, e dà accesso in sola lettura alla cartella del progetto |
| `aion-extract` | Server MCP Python | Estrazione di testo e tabelle da PDF e Office (vedi Estrazione dei documenti) |

### Tool attivi

pi per default dà al modello `read`, `bash`, `edit` e `write`, con i permessi dell'utente e senza conferme. Per ora, per scelta di prodotto, sono attivi tutti i tool nativi (`PI_TOOLS` in `src-tauri/src/pi.rs`); in futuro si restringeranno per profilo, perché AION Desktop è per tutti, non solo per sviluppatori:

- `--tools read,bash,edit,write,grep,find,ls,codemode,sandbox_install,apply_file,mcp__*`: i tool nativi, quelli dei server MCP, `sandbox_install` (pacchetti Python nella `.venv` della chat) e `apply_file`, registrati da `aion-permissions`. pi 1.10 dichiara il tool di un'estensione solo se `--tools` lo nomina.
- `apply_file {source, destination, summary}`: mette un documento generato nel workspace al posto di un file dell'utente (`src-tauri/src/documents/`). Giudicato come scrittura della destinazione (Auto passa nel workspace e nelle cartelle allegate; altrove card **Sostituisci (con backup)** · **Salva come copia** · **Rifiuta**). Prima della sostituzione l'originale è copiato in `sessions/<dir>/.backups/` e registrato nella tabella `file_backups` di `index.db` (schema v4); la sostituzione è atomica (`ReplaceFileW` / `rename`), rifiutata se l'originale è cambiato dopo la generazione o è aperto in Office (card **Riprova** · **Salva come copia**). Ogni documento scritto è registrato nella tabella `applied_documents` (schema v5): a fine turno una scheda per documento (tipo, nome, cartella) lo apre con l'app predefinita o, se non si può, lo mostra evidenziato nel Finder / Esplora file (`documents_open`, solo documenti registrati per quella chat) e, per un file sostituito, offre **Ripristina originale** (`documents_restore_backup`). Skill integrate, una per formato: `docx`, `xlsx`, `pptx` in `pi/plugins/aion/skills/`.
- `bash` gira con l'ambiente della chat: `VIRTUAL_ENV` e `PATH` verso `sessions/<radice>/.venv/` (che vede il set base condiviso tramite un `.pth`), `TMP`/`TEMP`/`TMPDIR` in `workspace/.tmp/` e le variabili Python (`PYTHONNOUSERSITE`, `PIP_REQUIRE_VIRTUALENV`, `PYTHONDONTWRITEBYTECODE`). La shell le manda con ogni `bash` autorizzato; dettagli in [piano-sandbox-agente.md](piano-sandbox-agente.md).
- La cartella di lavoro di ogni chat è `sessions/<radice>/workspace/`. Fuori da lì si passa dai permessi della chat, salvo la lettura dei file che l'utente ha trascinato nella chat (`sessions/<radice>/uploads/`, citati a pi con il percorso assoluto).
- I tool MCP sono visibili secondo la loro `exposure`. Quando chiedono conferma lo decide la shell (vedi Permessi dell'agente).
- `codemode` (esecuzione di JavaScript in QuickJS, senza file system né rete) è attivo insieme agli altri.

### Permessi dell'agente

pi non ha permessi: ogni tool gira con quelli dell'utente. Decide AION, prima di ogni chiamata e per singola chat, con una di tre modalità. Ogni nuova chat parte da «Auto» e senza nulla di abilitato; un ramo creato modificando un messaggio eredita modalità, cartelle allegate e risposte date sulle card, e della chat condivide la cartella.

| Azione | Chiedi approvazione | Auto | Accesso completo |
| --- | --- | --- | --- |
| Leggere nella cartella della chat, nei file allegati, nelle skill attive e nelle cartelle allegate | passa | passa | passa |
| Scrivere nella cartella della chat | chiede | passa | passa |
| Scrivere in una cartella allegata | chiede | passa | passa |
| Scrivere in un file o in una cartella consentiti sulla card «in questa chat» (in scrittura) | passa | passa | passa |
| Leggere o scrivere altrove | chiede | chiede | passa |
| `bash`: comando noto di sola lettura, su percorsi leggibili | chiede | passa | passa |
| `bash`: comando identico a uno già consentito nella chat | passa | passa | passa |
| `bash`: tutto il resto, rete compresa | chiede | chiede | passa |
| Plugin: strumento con `readOnlyHint` | passa | passa | passa |
| Plugin: ogni altro strumento | chiede | chiede | passa |
| Plugin: strumento già consentito «in questa chat» | passa | passa | passa |
| Tool sconosciuto | chiede | chiede | passa |

- **Strumenti dei plugin (MCP)**: seguono la modalità della chat. Chi si dichiara di sola lettura (`readOnlyHint`) passa sempre; il resto agisce fuori dalla cartella della chat (invia, modifica, elimina), quindi chiede anche in Auto. La card (`plugin`) offre anche «Questo strumento, in questa chat» (abilitazione `plugin_tool`, uno strumento e non tutto il server).
- **Regola del singolo plugin**: nella pagina del plugin, «Quando chiedere conferma»: *Come la chat* (predefinita), *Chiedi sempre* (anche in lettura e con accesso completo), *Non chiedere mai*. Vale per tutte le chat e gli agenti. La salva la shell in `plugins/.config/<plugin>.json` (`permission`) e la rilegge a ogni chiamata. «Non chiedere mai» decade se un aggiornamento cambia ciò che i server eseguono o contattano; la disinstallazione cancella la regola.
- **Eccezioni**: il plugin `aion` (browser dell'agente) passa sempre qui, perché ha conferme proprie sulle azioni delicate. Con Gmail, Google chiede in più la sua approvazione per le azioni che ritiene sensibili: AION non risponde al posto dell'utente, quindi possono comparire due card.
- **`codemode`** passa sempre: i tool che chiama al suo interno attraversano lo stesso controllo.
- **Cosa legge l'utente sulla card**: per `bash` la card mostra in evidenza una frase comprensibile («Leggere il contenuto di Bilancio.xlsx») e sotto, richiuso, il comando esatto. La frase la scrive il modello nell'argomento `description` che `aion-permissions` aggiunge al tool: nessun `if` sui comandi e nessuna seconda chiamata al modello. È una dichiarazione dell'agente, che può sbagliare o essere ingannato: nessuna regola la legge, gli avvisi li calcola la shell, «Questo comando, in questa chat» vale per il comando esatto, e il comando è già aperto se c'è un avviso o un carattere invisibile. Se la frase manca, la card mostra il comando. Per `write` ed `edit` il titolo dice se il file viene creato, modificato o sostituito (`change`, calcolato dalla shell).
- **«Spiegami meglio»**: sulla card di un comando in attesa, un modello spiega in due o tre frasi cosa succede in pratica, quali file sono coinvolti e cosa si può annullare. La richiesta (`src-tauri/src/command_explainer.rs`, guida in `command_explainer_prompt.md`) gira in un pi temporaneo, come «Migliora con l'AI», con il modello della chat. Riceve il comando, la descrizione già mostrata e il contenuto degli script che il comando nomina, solo se stanno nella cartella di lavoro (al massimo 3); degli altri il modello sa solo che non può leggerli. **Pausa e ripresa** non richiedono codice: la chiamata del tool è già ferma in attesa della risposta, senza scadenza, e riparte da lì quando l'utente risponde. La spiegazione non entra nel contesto della chat e non decide nulla. Chiudere la bubble o rispondere alla card la ferma. Con un modello locale a uno slot può svuotare la cache del contesto, quindi la ripresa può essere più lenta.
- **Posizioni protette**: chiedono anche in Auto e dentro una cartella abilitata, con un avviso e il solo «Consenti una volta». Sono i dati dell'app (esclusi cartella, allegati e skill attive della chat), le cartelle di credenziali (`~/.ssh`, `~/.aws`, `~/.gnupg`, portachiavi…), i file `.env` e le **scritture in `.git/`**, dove configurazione e hook possono far eseguire codice a un semplice `git status`.
- **Cartelle allegate**: allegare una cartella dal menu «+» del composer vuol dire *puntarla*: nessuna copia, l'agente lavora sull'originale. Si comporta come la cartella della chat (si legge sempre, si scrive solo in Auto), senza scelta tra lettura e scrittura. Resta allegata per tutta la chat, come chip nel composer, finché l'utente non la toglie; staccarla cancella anche le risposte «in questa chat» date su file e cartelle al suo interno. Home e radice del disco non si possono allegare (`folder_too_wide`), le posizioni protette nemmeno (`protected_path`). La finestra di sistema la apre Rust: la WebView non manda mai un percorso. Allegare un **file** invece lo copia in `uploads/`, come prima.
- **Nominare un percorso in chat**: scrivere «modifica X in Y» non dà accesso da solo, perché nel testo si può incollare di tutto. L'agente usa il percorso e, se è fuori dalle cartelle leggibili, compare la card.
- **Cosa si abilita dalle card**: un file, una cartella, un comando `bash` identico o uno strumento di un plugin, «in questa chat». Non c'è un elenco da gestire: si riparte da «Consenti una volta», o si stacca la cartella allegata che li contiene.
- **Chi decide**: solo `src-tauri/src/permissions/` (`decide`). L'estensione `aion-permissions` descrive la chiamata alla shell, mostra la domanda e riporta la risposta sul canale privato `aion-permissions:<nonce>`; l'abilitazione nasce dalla richiesta che la shell ha conservato, non da ciò che manda l'estensione. La modalità si rilegge a ogni chiamata, quindi un cambio a metà risposta vale subito.
- **Dove si salva**: chiave `permissions` dei metadati della chat. Se manca o è danneggiata vale il default: «Auto», senza nulla di abilitato. La UI non può scriverla con `conv_update_metadata`.
- **In caso di errore si blocca**: canale muto, risposta illeggibile o card chiusa fermano il tool. Se l'estensione non si è avviata, `profile_activate` fallisce e il messaggio non parte.
- **Ambiente di `bash`**: in ogni modalità si tolgono le chiavi dei provider e le variabili interne dell'app.

**È consenso, non isolamento.** Un comando approvato, o un server MCP dato a un agente, può fare tutto ciò che può fare l'utente. La rete si riconosce dal testo del comando: serve all'avviso nella card, il sistema non la blocca. Non c'è una sandbox per scelta di prodotto: l'agente deve lavorare sul computer reale, mentre le soluzioni valutate (la sandbox di AION Agents, OpenShell di NVIDIA) lo chiudono in un container o in una micro-VM.

Rischi residui noti:

- un comando approvato può leggere l'ambiente del processo di pi (su Linux `/proc/<pid>/environ`), dove stanno le chiavi dei provider: toglierle a `bash` evita la fuga accidentale, non un attacco mirato;
- `git show`, `git diff` e `git log -p` passano in Auto e possono mostrare un `.env` finito nella storia del repository;
- `readOnlyHint` lo dichiara il server stesso: uno disonesto può spacciare una modifica per lettura. Per questo l'anteprima dell'import mostra il comando o l'URL esatti e la regola «Chiedi sempre» ignora la dichiarazione;
- la descrizione di un comando può non corrispondere a ciò che il comando fa, e non ogni comando distruttivo produce un avviso (`rm` no): chi vuole la certezza apre il comando;
- le risposte «in questa chat» sono legate al nome dello strumento e restano se un aggiornamento cambia il server.

### Rischi da gestire

- **pi cambia spesso**: si fissa una versione esatta e la si aggiorna con una PR. I test di contratto sugli eventi RPC girano a ogni aggiornamento.
- **Nessuna modifica a monte**: il progetto chiude in automatico issue e PR dei nuovi contributori. Tutto ciò che serve va fatto con estensioni e configurazione.
- **Nessun sistema di permessi integrato**: il controllo dipende dall'estensione `aion-permissions`, da `src-tauri/src/permissions/` e dall'elenco dei tool. I test in `pi.rs` lo provano con il pi vero: vanno rilanciati a ogni aggiornamento.
- **Chiamate di rete**: senza `PI_OFFLINE=1` pi contatta `pi.dev` all'avvio. La variabile è sempre impostata.
- **Concorrenza**: Earendil sta costruendo una propria app desktop per pi (`apps/p4`, sperimentale). È un possibile concorrente e potrebbe orientare le API di pi verso le proprie esigenze.
- **RAM per processo**: un processo pi per conversazione attiva costa memoria. Va misurato nel prototipo per fissare N e K.

## Profili (agenti)

Come su AION Agent, ognuno si crea i propri agenti. Nell'interfaccia si chiamano "agenti", nel codice e nei file "profili".

### Campi

Sono gli stessi dei profili privati di AION Agent (tabella `user_profiles`):

- nome, descrizione e istruzioni (`SOUL.md`): **disponibili**;
- plugin e skill scelti: **disponibili** (campo `plugins`, vedi Plugin e skill);
- server MCP scelti: **disponibili** (per ogni plugin, un interruttore per server; vedi Server MCP dei plugin);
- colore e simbolo: **disponibili**, solo grafica (campi `color` e `symbol`). Sono id brevi presi da due elenchi chiusi (9 colori, 25 simboli; la shell li controlla, `profile_invalid_look` se sconosciuti, la UI li disegna). Se mancano, o sono sconosciuti, la UI usa un colore ricavato dallo slug e il robot; AION è rosso con le scintille. Come `plugins`, omettere il campo in un aggiornamento lascia quello salvato. Non arrivano mai al modello né a pi;
- gruppi di tool: da fare;
- modello e livello di ragionamento predefiniti: da fare.

Limiti: nome obbligatorio e fino a 128 caratteri, descrizione fino a 1.000, istruzioni fino a 20.000. Nessun limite al numero di agenti. Lo slug nasce dal nome più un suffisso casuale e non cambia rinominando: così un agente nuovo non eredita le chat di uno eliminato con lo stesso nome.

La pagina Agenti (`ui/src/screens/agents/`, rotta `/profiles`) è una vetrina di locandine (colore e simbolo dell'agente) con `AgentEditorDialog` (un solo dialogo per creare, in quattro passi Inizio, Aspetto, Comportamento, Capacità, e per modificare, con le schede libere) e `DeleteAgentDialog`; i dialoghi usano `<dialog>` nativo. La scelta delle capacità (`SkillPicker`) mostra le skill e i server dei plugin installati come riquadri. Gli esempi pronti stanno in `agent-examples.ts`. I dati passano dalla porta `profiles` (`ui/src/data/profiles.ts`) e dai comandi `profile_*` della shell (`src-tauri/src/profiles.rs`).

### Migliorare le istruzioni con l'AI

Nel passo Comportamento l'utente scrive una bozza e preme «Migliora con l'AI»: un modello la riscrive come istruzioni complete, sempre modificabili e con «Annulla» per tornare alla bozza. La bozza cambia solo quando il testo è completo: se l'utente ferma la scrittura o il modello fallisce, resta com'era. Il modello è l'ultimo scelto nelle chat, se disponibile, altrimenti quello corrente di pi.

- **Processo**: ogni richiesta avvia un pi temporaneo (`src-tauri/src/agent_writer.rs`, vedi Ciclo di vita di pi). La guida per il modello è `src-tauri/src/agent_writer_prompt.md`.
- **Comandi**: `agent_improve_instructions` (il testo arriva a pezzi su un `Channel`) e `agent_improve_cancel`. Una richiesta alla volta, al massimo cinque minuti. Errori: `writer_invalid`, `writer_busy`, `writer_cancelled`, `writer_timeout`, `writer_failed`.
- **UI**: porta `agentWriter` (`ui/src/data/agent-writer.ts`), stato in `useInstructionsWriter.ts`. Chiudere il dialogo ferma il modello.

### Da profilo a pi

Un processo pi serve molte chat, una dopo l'altra. Le opzioni di avvio obbligherebbero quindi a riavviare pi a ogni cambio di agente, e le istruzioni seguono un'altra strada:

1. prima di ogni turno la UI chiama `profile_activate` con la conversazione;
2. la shell scrive le istruzioni dell'agente di quella chat in `pi/aion/active-instructions.md` (file vuoto se non ne ha), le sue skill attive in `pi/aion/active-plugins.json`, le cartelle allegate alla chat in `pi/aion/attached-folders.json` (sempre, anche `[]`, così non passano da una chat all'altra) e, dopo una scansione della cartella, il progetto della chat in `pi/aion/active-project.json` (svuotato per le chat che non sono di progetto). In `active-side-thread.md` scrive da dove nasce il thread (vuoto per le altre chat, vedi Thread). Ogni corsia laterale ha la sua cartella al posto di `pi/aion/`;
3. l'estensione `aion-prompt`, su `before_agent_start`, legge il primo file (variabile `AION_AGENT_PROMPT_FILE`) e aggiunge la sezione al prompt di sistema, o la toglie se è vuoto. Con lo stesso evento legge il terzo (variabile `AION_ATTACHED_FOLDERS_FILE`) e, se ci sono cartelle allegate, aggiunge la sezione `attached_folders` (percorsi come stringhe JSON, perché un nome di cartella non diventi istruzione). Legge anche il file del progetto (variabile `AION_ACTIVE_PROJECT_FILE`) e aggiunge la sezione del progetto (vedi Progetti), e quello del thread (variabile `AION_ACTIVE_SIDE_THREAD_FILE`, sezione `side_thread`);
4. l'estensione `aion-plugins`, sullo stesso evento, legge il secondo (variabile `AION_ACTIVE_PLUGINS_FILE`) e sostituisce `systemPromptOptions.skills` con l'elenco `{name, description, filePath}`. pi parte con `--no-skills`, così le skill dell'utente in `~/.agents/skills` non entrano nell'app. Il modello vede nome e descrizione e apre `SKILL.md` con `read` quando serve.

Se l'attivazione fallisce il turno non parte: meglio un errore visibile che una risposta con le istruzioni dell'agente sbagliato. Ogni processo pi ha i propri file, così le conversazioni che rispondono insieme possono usare agenti diversi.

Le skill seguono la stessa strada, quindi non servono riavvii. Gli altri campi non sono ancora collegati; con un processo per conversazione diventerebbero opzioni di avvio:

| Campo del profilo | Opzione di pi |
| --- | --- |
| Server MCP | Estensione `aion-mcp`, che registra e toglie i server dell'agente a ogni messaggio (vedi Server MCP dei plugin) |
| Gruppi di tool | `--tools` con i tool del gruppo, sempre controllati dall'estensione `aion-permissions` |
| Modello e ragionamento | `--model <provider>/<id>` e `--thinking <livello>` |

Per i server MCP pi offre due strade: il file di progetto `.pi/mcp.json`, che pi legge solo dopo la fiducia concessa al progetto, oppure un'estensione che registra solo i server scelti. Si usa l'estensione `aion-mcp`: la registrazione vale per sessione e non si salva, quindi si rifà a ogni messaggio. pi parte con `--no-mcp`, così il suo gestore predefinito (che legge `mcp.json` e scrive i token in `mcp-auth.json`) non gira.

### Regole

- Il profilo si sceglie dal menu accanto al messaggio, come nella chat di AION Agents: si può cambiare in ogni momento, anche a chat avviata, e vale dal messaggio successivo. Ogni chat ricorda il suo nell'indice (`conversations.profile_slug`).
- La stella del menu imposta il profilo con cui iniziano le chat nuove. È una preferenza locale della UI (`localStorage`), non un campo del profilo.
- Le modifiche a un profilo valgono anche per le chat già aperte, dal messaggio successivo: le istruzioni non si copiano nella chat.
- Le chat di un profilo eliminato restano e passano al profilo integrato.
- Per eliminare un profilo bisogna scriverne a mano il nome esatto (maiuscole e spazi compresi): il campo rifiuta testo incollato o trascinato. Apostrofi, virgolette e trattini tipografici valgono come quelli della tastiera, altrimenti certi nomi non si potrebbero confermare. È un controllo della sola UI.
- Con l'app arriva un profilo integrato "AION", che si può modificare ma non cancellare.
- Da fare: la creazione guidata (`wizardGenerate` e `wizardRefine` in chat-ui) usa una chiamata a pi senza tool, che restituisce la bozza del profilo in JSON.
- I profili dell'istanza AION restano sul server: dopo il login si vedono e si usano nello spazio Azienda con il client originale, senza copiarli in locale.

## Plugin e skill

L'unità è il **plugin**, nel formato di Claude: una cartella con `.claude-plugin/plugin.json` (facoltativo, solo `name` obbligatorio), `skills/<nome>/SKILL.md` e `.mcp.json` (o `mcpServers` nel manifest). Un `SKILL.md` alla radice conta come una sola skill. Il catalogo si aggiungerà sullo stesso formato, senza migrare dati.

- **Per agente, nessun interruttore globale**: ogni agente sceglie i suoi plugin in `agent.json`, `plugins: {"<id>": {"enabled": true, "disabled_skills": []}}`. Si salvano le skill spente, così una skill aggiunta da un aggiornamento del plugin è subito attiva. Campo assente (agenti esistenti, agente integrato) = solo il plugin `aion` attivo. Disinstallare un plugin toglie i riferimenti da tutti gli agenti, così una reinstallazione non riattiva in silenzio codice di terzi.
- **Origini**: `aion` (incluso nell'app, riscritto a ogni avvio, non cancellabile), `personal` (skill create dall'utente), importati da cartella, `.zip` o `.skill`, e in futuro il catalogo AION. Gli id `aion` e `personal` sono riservati.
- **Nomi**: il modello vede `<plugin>:<skill>`, o solo `<skill>` per quelle personali, quindi nessuna collisione.
- **Import in due passi**: la shell apre la finestra di scelta e copia in `plugins/.staging/`; l'utente vede l'anteprima (skill, script, server MCP con il comando o l'URL esatto, componenti ignorati come commands, agents, hooks, bin) e solo poi installa, scegliendo gli agenti. Difese: nomi di file confinati nella cartella, niente symlink né `..`, limiti a dimensione e numero di file, rifiuto dei valori MCP `!comando`, SHA-256 registrato.
- **Avviso**: le skill possono contenere script e `bash` è attivo, quindi un plugin importato può eseguire codice. L'anteprima lo dice.
- Un plugin danneggiato viene saltato e segnalato nella pagina Plugin, senza bloccare la chat.
- **Pagina Plugin**: una galleria corta con al massimo sei riquadri per sezione (Installati, Verificati da AION, Marketplace); «Mostra tutti» apre la pagina della sola sezione (`SectionPage.tsx`), con filtri per categoria. In alto: Aggiorna (rilegge plugin e cataloghi), Fonti e Aggiungi (cartella, file, link GitHub, server MCP); «Nuova skill» sta dentro «Le mie skill»; Gmail e Microsoft 365 passano da «Verificati» a «Installati» quando sono configurati e attivi per almeno un agente; nella pagina di «Installati», «I miei plugin» sono le skill personali e gli import senza `source` (cartella, zip, server MCP). La pagina di un plugin si apre con un pannello (`Hero` in `reader-parts.tsx`: logo, nome del catalogo, agenti) e prosegue a tutta larghezza; le impostazioni obbligatorie vengono prima dei server. Ha un interruttore per agente (`profiles.update`, la stessa scelta dell'editor); la pagina di una skill ne ha uno per agente che vale solo per quella skill, e «Le mie skill» mostra gli agenti sotto ogni skill, senza un interruttore per tutte. Siccome si salvano le skill spente, una skill personale nuova (creata o importata da sola) viene scritta come spenta negli agenti che usano già skill personali e non sono stati scelti (`assignSkill` in `plugin-form.ts`, `profiles::assign_skill`). Per Gmail e Microsoft 365 permessi e comando del server si modificano lì (campi `scopes` e `command` di `userConfig`): la shell accetta solo `npx` con `@softeria/ms-365-mcp-server` (`connectors::check_settings`), perché quel programma riceve il token dell'utente, e permessi diversi richiedono un nuovo accesso. Il testo di una skill si legge con `plugin_skill_get(pluginId, name)`, per qualsiasi plugin: l'id deve essere un id sicuro e la skill si cerca per nome tra quelle trovate dal caricamento del manifest (che non segue i link), mai costruendo un percorso dai parametri. Il titolo di ogni skill (primo `# titolo`) e il flag `hasScripts` arrivano già in `plugin_list`, quindi la pagina non fa una lettura per skill.

**Marketplace** (piano: `docs/piano-marketplace-plugin.md`): la shell segue i marketplace in formato Claude (di default `anthropics/claude-plugins-official`, `plugins/marketplaces.json`), ne tiene il catalogo in `plugins/.marketplaces/` e installa una voce scaricando lo zip di GitHub a un commit preciso (`plugins/download.rs`), poi la passa all'import in due passi qui sopra; lo stesso vale per un link GitHub incollato. La sorgente (repo, commit, marketplace) è registrata in `installed.json`. Dal catalogo ufficiale si tolgono i plugin con una licenza non adatta (`plugins/excluded.rs`). Le icone le scarica la shell (`plugins/icons.rs`). pi non installa nulla. Fase successiva: aggiornamenti e catalogo dei connettori verificati da AION.

### Server MCP dei plugin

I server si dichiarano nel plugin e basta: nessuna aggiunta a mano. Per comodità la pagina Plugin ha «Aggiungi server MCP» (nome + JSON incollato): `plugin_import_mcp` lo impacchetta in un plugin con il solo `.mcp.json` e lo manda nello stesso import in due passi, quindi anteprima, avvisi e scelta degli agenti sono quelli di sempre. Gli stessi file Claude (`.mcp.json`, `mcpServers`, `userConfig`) vengono letti da `src-tauri/src/plugins/mcp.rs` e convertiti nel formato di pi. Non si riscrive il client MCP: connessioni, strumenti e OAuth restano il codice di pi (`createMcpExtension`), cambia solo chi lo avvia.

- **Avvio**: pi parte con `--no-mcp` e con l'estensione `pi/extensions/aion-mcp.ts`, che avvia lo stesso codice con due opzioni: `loadConfig` vuoto (i server arrivano solo dai plugin) e un archivio `credentials` proprio. A ogni messaggio (evento `input`) l'estensione chiede alla shell i server attivi dell'agente e li registra o li toglie. I server partono quindi al primo messaggio dopo un cambio di chat o di agente, non all'apertura. L'elenco `--tools` di pi contiene `mcp__*`: senza una voce `mcp__`, pi 1.10 nasconde al modello i tool dei server registrati da un'estensione (contrariamente a `mcp.md`).
- **Cosa scrive la shell**: `profile_activate` mette in `active-plugins.json` solo **riferimenti** (`{plugin, server}`), mai valori. La risoluzione (`${CLAUDE_PLUGIN_ROOT}`, `${user_config.X}`, `${VAR}`) la fa solo Rust, quando l'estensione la chiede.
- **Canale privato estensione ↔ shell**: l'estensione chiama `ctx.ui.input("aion-mcp:<nonce>", <JSON>)`; la shell lo intercetta in `forward_record` (`mcp_bridge.rs`), non lo inoltra alla WebView e risponde con `extension_ui_response`, da un thread a parte (il portachiavi può bloccare). Operazioni: `active`, `server`, `oauth_save`, `oauth_remove`, `result`. Il **nonce** è casuale a ogni avvio di pi, passato nell'ambiente (`AION_MCP_NONCE`), cancellato da `process.env` dall'estensione e tenuto in `globalThis`; una richiesta con nonce sbagliato non si intercetta. Rischio residuo: su Linux un `bash` lanciato dal modello con lo stesso utente potrebbe leggere `/proc/<pid>/environ` e scoprire il nonce; da lì potrebbe solo chiedere a un canale che risolve segreti dei plugin che l'utente ha già scelto per l'agente.
- **Comando modificabile**: per i plugin non inclusi nell'app, anche quelli del catalogo AION, l'utente può cambiare la riga di comando di un server locale o l'URL di uno remoto (`plugin_launch_set`, `plugins/launch.rs`). La modifica sta nel file di configurazione del plugin (`launch`), mai nella sua cartella: il repository resta l'originale, un aggiornamento non la cancella e «Reimposta parametri originali» la dimentica e basta. Si applica in un solo punto, `store::resolve_one`, dal messaggio successivo. Al salvataggio si rifiutano virgolette aperte, URL non http(s) e riferimenti `${...}` senza valore. `env`, intestazioni e accesso restano quelli del plugin: una chiave scritta nel comando sarebbe salvata in chiaro.
- **Segreti**: i valori sensibili (`sensitive` o `${VAR}` non dichiarata) stanno nel portachiavi (servizio `…plugin-secrets`), gli altri in `plugins/config/<plugin>.json`; la WebView riceve solo `set: true/false` per un segreto. I **token OAuth** stanno nel portachiavi (servizio `…mcp-oauth`, `{url,state}` per server), mai in `mcp-auth.json`: l'estensione li tiene in memoria e li riscrive tramite `oauth_save`. Valori lunghi sono divisi in più voci (Windows limita ogni voce a 2560 byte).
- **Chiavi dei provider**: pi passa l'ambiente intero ai server locali. Per ogni server `stdio` le variabili delle connessioni remote (e i nomi storici in `secrets::LEGACY_ENV_VARS`) e di `runtime.pi_env()` sono impostate a stringa vuota. I valori che iniziano con `!` (pi li eseguirebbe) sono rifiutati; `$` e `!` sono protetti con `$$` e `$!`.
- **Non supportati** (il server resta in elenco con il motivo): `auth` (manderebbe una chiave provider al server), `headersHelper`, `oauth.clientSecret`, `cimd`, trasporti `sse` e `ws`. Fuori da questa fase: catalogo AION, `.mcpb`/`.dxt`. Node e uv non sono inclusi: se manca `npx` o `uvx` l'azione di prova mostra l'errore (`exec_path.rs` cerca anche in nvm, Volta, Bun, Cargo).
- **Conferma degli strumenti**: secondo la modalità della chat e la regola del plugin (vedi Permessi dell'agente). Gli `allowedTools` salvati in `agent.json` da versioni precedenti non servono più e non si leggono.
- **Disinstallazione o sostituzione**: se cambiano comando, argomenti o URL di un server si cancellano segreti e «sempre» salvati; la disinstallazione toglie anche configurazione, segreti, token e cartella dati.
- **Prova e accesso dalla pagina Plugin**: `mcp_action(check|login|logout|reconnect)` e `mcp_cancel` inviano a pi `/aion-mcp <azione> <id> <server>`, che riusa il gestore di `/mcp` di pi e riporta stato e strumenti sul canale. Con una risposta in corso restituiscono `mcp_busy`.
- **Limiti**: pi ricarica le estensioni a ogni cambio di chat; `credentials` e `loadConfig` non sono documentati da pi, quindi a ogni aggiornamento di pi si rilanciano i test `mcp_*` in `pi.rs` (pi vero, server MCP finto in `src-tauri/tests/fake-mcp.mjs`).

## Funzioni di AION in locale

Memoria, Hermes, progetti e automazioni esistono già in AION, ma nel backend Python, che pesa troppo per il desktop e chiamerebbe i modelli da solo. Nel desktop si rifanno così:

- **Dentro pi**, come estensioni TypeScript, ciò che lavora sul turno: memoria e Hermes. Le chiamate al modello passano da pi, che resta l'unico a interrogare gli LLM.
- **Nella shell**, ciò che deve vivere anche senza conversazioni aperte: il pianificatore delle automazioni.

Il codice Python di AION nel submodule `vendor/` è il riferimento: stessi algoritmi, stessi formati dove ha senso, e i suoi test come base per quelli nuovi.

### Memoria a lungo termine (Mnemos)

Mnemos in AION sono circa 3.000 righe (`src/memory/mnemos/`): note e riassunti gerarchici, ricerca ibrida FTS più embedding, estrazione dopo ogni turno e consolidamento periodico. L'estensione `aion-memory` ne riprende il funzionamento:

- **Richiamo**: prima di ogni turno cerca le note pertinenti e le aggiunge al contesto.
- **Estrazione**: alla fine del turno chiede al modello le note nuove in JSON e le salva.
- **Consolidamento**: periodicamente riassume e compatta le note vecchie, come `dream.py`.
- **Tool**: `memory_search`, `memory_save` e `memory_forget`.
- **Ambiti**: personale e `project:<slug>`, come in AION.
- **Archivio**: `memory.db`, SQLite con FTS5.
- **Embedding**: dal provider se offre l'endpoint `/embeddings`, oppure da un piccolo modello locale su llama-server. Senza embedding la ricerca usa solo FTS, come già fa Mnemos.

Per la memoria a breve termine si usa la compattazione automatica del contesto di pi, al posto del consolidatore STM di AION. Nell'interfaccia si riusa `UserMemoryNotesPanel` di chat-ui, con l'adattatore al posto di `lib/api/user-memory.ts`.

### Apprendimento delle skill (Hermes)

Hermes in AION sono circa 360 righe (`src/learning/`). L'estensione `aion-learning` le riporta su pi:

- dopo un turno riuscito con più tool, chiede al modello se ne vale una skill e la scrive come `SKILL.md` in `pi/skills/generated/`;
- confronta la skill nuova con quelle esistenti e unisce i duplicati (`dedup.py`) o corregge quella esistente (`skill_patcher.py`);
- propone suggerimenti all'utente (`nudge.py`) con una card nella chat.

Le skill generate sono nel formato Agent Skills, quindi pi le carica come le altre. L'utente le vede, le modifica o le cancella, e sceglie in quali profili usarle.

### Progetti

In locale un progetto è uno spazio di lavoro personale: una **cartella vera sul computer dell'utente**, visibile nel Finder o in Esplora risorse, con istruzioni, documenti e chat in comune. È la differenza voluta rispetto ad AION Agents, dove la cartella `data/projects/<slug>/` sta sul server. La condivisione con i colleghi resta nello spazio Azienda, dove i progetti dell'istanza hanno già membri e permessi. Codice: `src-tauri/src/projects/` (shell), `ui/src/data/projects.ts` (porto), `ui/src/screens/projects/` (schermate).

- **Cartella**: alla creazione si usa `~/Documents/AION/<nome>/` (con un suffisso se esiste già) oppure una cartella scelta col dialogo nativo, anche non vuota: i file che contiene restano dove sono. La WebView non manda mai un percorso, solo l'id opaco della scelta (`pickId`). Si rifiutano la home, la radice del disco e la cartella dati dell'app. Rinominare il progetto non rinomina la cartella, perché i percorsi già scritti nelle chat si romperebbero.
- **Metadati**, come `context/` in AION, ma dentro la cartella così il progetto è autosufficiente: `<cartella>/.aion/project.json` (`{id, version}`: riconosce la cartella quando la si ricollega), `.aion/SOUL.md` (istruzioni, al massimo 12.000 caratteri; testo vuoto = file tolto) e `.aion/derived/<hash del percorso>/` con `text.md` e `meta.json` (testo estratto da un PDF, rigenerato quando cambiano data o dimensione). Nome, descrizione e percorso stanno in `index.db`.
- **Chat**: `conversations.project_id` si fissa alla creazione (`project_conv_create`, idempotente sull'id scelto dalla UI) e non cambia; rami e side thread lo ereditano. I file di pi restano in `sessions/<radice>/`; cambia solo la `cwd` della sessione, che è la cartella del progetto, quindi l'agente legge e scrive lì e l'utente vede subito i file creati. `SessionInfo` restituisce `sessionRoot` in modo esplicito, perché non si ricava più dalla `cwd`. Le chat di progetto non compaiono nella lista principale; hanno cartelle di chat proprie (`folders.project_id`).
- **Sincronia**: nessun watcher. La cartella si rilegge quando si apre il progetto e prima di ogni turno di una sua chat (`profile_activate` → `write_active_project`). La scansione salta `.aion/`, i file nascosti, `node_modules`, `__pycache__` e `target`, si ferma a 2.000 file e 8 livelli, e mette in coda l'estrazione dei PDF nuovi o cambiati (uno alla volta, con `aion_extract`). I file di testo si leggono direttamente; i documenti Office restano "non estratti" finché non arriva un estrattore adatto.
- **Prompt**: la sezione del progetto la aggiunge `aion-prompt` (non c'è un'estensione `aion-project`), sul modello di `build_project_prompt` di AION: nome e cartella di lavoro, `<project_instructions>` (che non scavalcano le regole di sistema) e `<project_documents>`, l'elenco dei file con stato e, per i PDF, il percorso del testo estratto. Nessun testo dei documenti nel prompt e nessun RAG: l'agente li apre da solo.
- **Permessi**: per una chat di progetto lo spazio di lavoro dei permessi è la cartella del progetto, con le regole di sempre (scrittura libera in Auto, con conferma in Ask). `.aion/` è protetta in scrittura (avviso `project_meta`): le istruzioni si cambiano dall'editor dell'app. Anteprima e download dei file passano dall'asset protocol, a cui la shell aggiunge a runtime la cartella del progetto (esclusa `.aion/`) senza allargare lo scope statico.
- **Cartella non trovata**: se l'utente la sposta o la rinomina fuori dall'app, il progetto risulta `missing` e la UI propone "Ricollega", che punta il progetto a un'altra cartella.
- **Eliminazione**: toglie le chat del progetto, la riga nell'indice e `.aion/`. La cartella e i file dell'utente restano sempre.
- **UI**: `/projects` (`ProjectsPage`: griglia di riquadri colorati nello stile di Agenti, con nuova chat, impostazioni, apertura cartella ed eliminazione dal menu; `NewProjectDialog`, `DeleteProjectDialog`) e `/projects/<slug>` (`ProjectWorkspace`: composer che apre la chat con `pending-first-message`, `ProjectChatTree`, pannello laterale `ProjectSidePanel` con `DocumentsSection` e le istruzioni in `SoulEditorDialog`, `ProjectSettingsDialog`). L'intestazione della chat mostra il badge del progetto. Nel dock di una chat di progetto la scheda Progetto (`dock/ProjectFilesPanel`, stesso elenco di `DocumentsSection`) mostra tutta la cartella e apre i file in anteprima; in Output e Script restano solo i file prodotti da quella chat (`dock/project-chat-files.ts`). Pannello del progetto e dock della chat usano la stessa cornice, `components/panel/SidePanel`. Le automazioni del progetto stanno nel tab Automazioni (vedi Automazioni). Restano fuori memoria del progetto (ambito `project:<slug>`), membri e inviti.

### Thread

Un thread approfondisce un passaggio di una risposta senza interrompere la chat. Il comportamento è quello di AION\_Agents (`vendor/aion-agent/docs/clients/side-threads.md`), con dati e agente locali.

- **Dati**: un thread è una riga di `conversations` con `parent_conversation_id`, `parent_message_id` e `anchor_json` (citazione, prefisso, suffisso). Nasce al primo invio (`side_thread_create`), un solo livello di profondità; stesso messaggio e stessa citazione riaprono quello esistente. Copia dalla chat profilo, progetto, impostazioni e permessi, e usa la stessa cartella di sessione, quindi vede allegati e file di lavoro. Si elimina con la chat. Un ramo creato da un thread è una chat normale.
- **Permessi**: sono copiati alla creazione. Le modifiche successive nella chat non passano al thread, e viceversa.
- **Contesto**: `store::side_threads::context` lo ricalcola a ogni turno (fino a 4 messaggi precedenti, la risposta attorno al passaggio, il passaggio, i percorsi degli allegati) e `aion-prompt` lo aggiunge al prompt di sistema. Non finisce mai nei messaggi salvati.
- **UI**: `ui/src/chat/side-thread/` (selezione, evidenziazione, conversazione del pannello), `ui/src/dock/SideThreadPanel.tsx`, righe annidate in `ui/src/shell/Sidebar/SideThreadRows.tsx`. Un thread si apre anche come pagina (`/c/<id>`) e con `/c/<chat>?thread=<id>`. Modello, ragionamento e agente sono quelli correnti della chat; la modalità è sempre normale.
- **Eliminazione**: prima di eliminare una chat la UI ferma i turni in corso suoi, dei rami e dei thread (`ui/src/shell/stop-turns-of-chat.ts`), altrimenti l'ultima risposta salvata la farebbe ricomparire.
- **Limiti**: su macOS 13 la CSS Custom Highlight API può mancare e il passaggio non viene evidenziato. I thread contano nel limite delle risposte in contemporanea (vedi Ciclo di vita di pi).

### Automazioni

Schema e piano di lavoro: `docs/piano-automazioni.md`. Codice: `src-tauri/src/automations/` (`store`, `cron`, `runner`, `scheduler`, `notify`, `commands`) e `src-tauri/src/lifecycle.rs`.

**Dati.** `automations` ha i campi di `scheduled_jobs` di AION: nome, descrizione, espressione cron, fuso orario, profilo, prompt, chat `fixed` (sempre la stessa) o `new`, progetto facoltativo (cascata alla cancellazione), più `permission_mode` (`ask`, `auto`, `full`; default `auto`), `enabled`, `pause_reason` (vuoto se attiva o messa in pausa a mano; altrimenti il motivo, ad esempio `profile_missing`, `project_access_lost`) e `next_run_at`. `automation_runs` tiene lo storico (ultime 50 per automazione): `trigger` (`scheduler`, `manual`, `catchup`) e `status` (`running`, `success`, `error`, `skipped`, `needs_confirmation`). Limite di 50 automazioni. Il calcolo della prossima esecuzione gestisce l'ora legale.

**Pianificatore (nella shell).** Un thread si sveglia ogni 30 secondi e confronta l'orologio reale con `next_run_at`: dopo sospensione o cambio d'ora non si perde nulla, al tick successivo l'automazione risulta in ritardo. Entro 60 secondi la partenza è puntuale (`scheduler`). Se l'app era chiusa o il PC in sospensione, le esecuzioni perse partono **una sola volta** (`catchup`, tutte le ore saltate unite) se rientrano nella finestra di 6 ore; oltre, la run è registrata come `skipped` ("missed while the app was not running"). Un'automazione ancora in corso salta la nuova run (`skipped`, "already running"). Al massimo 2 esecuzioni contemporanee: un modello locale serve una richiesta alla volta, le altre aspettano il tick successivo. Le run rimaste `running` per un crash sono chiuse all'avvio, prima di far partire il pianificatore. Finestra e limiti sono costanti, non ancora impostazioni.

**Esecuzione.** Ogni run avvia un pi dedicato e di breve vita, non quello condiviso con la chat aperta (che scrive i file globali `pi/aion/active-*` e inoltra gli eventi alla UI). I file `active-*` della run stanno in `pi/aion-runs/<run_id>/`, gli eventi vanno in un sink e non alla UI; pi e cartella sono chiusi e rimossi comunque finisca la run. Timeout di 30 minuti. Il prompt va in una chat normale (nuova, o quella fissa dell'automazione) con metadati `source = scheduled_job`, che l'utente può aprire e continuare; dentro un progetto la chat è del progetto e le istruzioni e le cartelle del progetto valgono come in una chat normale. Se il profilo o la cartella del progetto non esistono più, l'automazione si mette in pausa col relativo `pause_reason`.

**Permessi.** Ogni automazione ha la sua modalità, scritta sulla chat prima della run (vince su quella del progetto). Il gate è **non interattivo**: ciò che richiederebbe una conferma (`ask`) viene rifiutato, la run finisce come `needs_confirmation` e il messaggio nomina il tool negato. Senza l'utente non si scrive né si invia nulla che non sia già permesso.

**Tray e ciclo di vita.** Con almeno un'automazione abilitata, o mentre l'agente sta rispondendo o aspetta l'utente, chiudere la finestra la nasconde e l'app resta nel tray (menu: Apri AION, Esci); altrimenti la chiusura esce. Finito il turno l'app resta nel tray, così il clic sulla notifica può ancora aprire la chat. "Esci" e i percorsi di uscita del sistema fermano i processi in background come sempre. Su macOS, a finestra nascosta la policy passa ad `Accessory` (sparisce dal Dock e da Cmd-Tab: resta solo l'icona nella barra dei menu) e torna `Regular` quando la finestra riappare. L'avvio al login è attivo per default se esiste almeno un'automazione abilitata e spento altrimenti, salvo scelta esplicita dell'utente (salvata in `shell-settings.json`); la voce di login passa `--background`, quindi l'app parte con la finestra nascosta. Le build di debug non toccano le voci di login (`tauri dev` registrerebbe il binario di sviluppo). La UI mostra l'avviso sul ciclo di vita e l'interruttore (`autostart_status`, `autostart_set`).

**Notifiche.** All'inizio di una run non avviata a mano la shell manda una notifica, che si può spegnere dalle Impostazioni (`automation_start_notice` in `shell-settings.json`); il clic apre solo l'app, perché la chat resta vuota fino alla fine. A fine run ne manda una con l'esito (nome massimo 60 caratteri, testo massimo 160), che su Windows sostituisce la prima; il clic apre la chat della run (vedi Notifiche di sistema). I testi sono nella lingua della UI; la shell ricorda gli ultimi ricevuti in `shell-texts.json`, perché all'accesso una run può partire prima che la UI sia pronta.

**UI.** Pagina `/schedules` e tab Automazioni del progetto (`AutomationsSection`), con storico delle run, "Esegui ora", pausa e ripresa. Componenti portati da chat-ui: `SchedulesPanel`, `ScheduleJobDialog`, `CronScheduleBuilder`, `AutomationPoster` (ex `ScheduleJobCard`), `SchedulesEmptyState`, `DeleteScheduleDialog` (vedi `ui-port-manifest.md`). Pagina e tab condividono `AutomationGrid`, che esegue le azioni dei riquadri; lo storico è in `RunHistoryDialog`. Lo stile dei riquadri di Progetti e Automazioni sta in `ui/src/components/poster/`, sopra quello di Agenti (`screens/agents/agents.css`). Il colore si sceglie nelle finestre di creazione e modifica (`ColorField`, gli stessi nove degli agenti) ed è salvato come id breve nella colonna `color` di `projects` e `automations` (schema v8, controllato da `profiles::clean_color`); se è vuoto, `colorOf` lo ricava dal nome dell'automazione o dallo slug del progetto. Accanto all'orologio, `ScheduleArt` mostra una pagina di calendario solo per un singolo giorno della settimana o del mese. Nel browser (`ui-dev`) la porta usa un adapter in memoria che non pianifica nulla.

**Limiti.** Non gira se l'app è chiusa del tutto (anche dal tray con "Esci") né se il PC è in sospensione: al risveglio vale la finestra di recupero di 6 ore. Nelle chat create dalle run compare solo il testo della risposta, senza le card dei tool.

**Fuori dalla v1.** Tool dell'agente `create_scheduled_job` (creare automazioni dalla chat); voci del sistema operativo che svegliano il PC (launchd, Task Scheduler); modello per singola automazione; "Esegui ora" nel menu del tray; badge "programmata" nell'intestazione della chat.

### Notifiche di sistema

Avvisano l'utente quando non sta guardando la chat. Codice: `ui/src/shell/notifications/` (quando avvisare, impostazioni) e `src-tauri/src/notifications.rs` (focus della finestra, notifica, icona nella barra, clic). Plugin ufficiale `tauri-plugin-notification`, versione 2.6 o successiva: è la prima che segnala i clic su desktop.

| Evento | Quando |
|---|---|
| Risposta finita o fallita | Solo se la finestra non è in primo piano |
| Domanda, permesso o conferma dell'agente; piano da approvare o con domande | Anche con la finestra in primo piano, se è aperta un'altra chat o un'altra pagina |
| Richiesta del browser o di un servizio collegato | Anche con la finestra in primo piano, se non è aperta una chat (la card compare in qualsiasi chat) |
| Turno fermato dall'utente | Mai |

- **Testo**: titolo della chat e motivo, mai il contenuto della conversazione, perché può comparire sulla schermata di blocco.
- **Aspetto**: nome e logo di AION, titolo della chat, motivo e un pulsante (Rispondi, Apri la chat, Apri AION). Su Windows la notifica è scritta da noi (`notifications/toast.rs`, API WinRT) e firmata con un'identità registrata in `HKCU\Software\Classes\AppUserModelId`; il pulsante è rosso su Windows 11. Se fallisce, si usa il plugin. Su Linux passa dal plugin con logo e pulsante, se l'ambiente li mostra; su macOS l'icona è sempre quella dell'app. Cornice, caratteri e posizione sono del sistema operativo.
- **Clic**: su notifica o pulsante riporta la finestra davanti e apre la chat (`notification://open`). Su Windows una nuova notifica della stessa chat sostituisce la precedente. Su Linux il clic dipende dall'ambiente desktop. Per questo anche l'icona nella barra o nel Dock chiede attenzione.
- **Impostazioni → Notifiche**: tre interruttori (serve l'utente, l'agente ha finito, parte un'automazione) e una notifica di prova. I sistemi non dicono all'app se l'utente ha disattivato le notifiche.
- **Sviluppo**: con `tauri dev` su Windows l'identità è separata (`com.aion-asa.desktop.dev`), così non cambia quella dell'app installata; su macOS la notifica appare a nome del Terminale, che deve avere il permesso di inviarne. Se il progetto è in una cartella protetta da macOS, come la Scrivania, il sistema non può leggere l'eseguibile e rifiuta ogni notifica senza che l'app lo sappia: si compila fuori con `CARGO_TARGET_DIR` (vedi [CONTRIBUTING.md](../CONTRIBUTING.md#setup-locale)).
- **Da verificare a mano**: app installata su Windows, macOS (il plugin usa l'API `NSUserNotification`, deprecata da Apple), GNOME e KDE.

### Impostazioni

Pagina `/settings/<sezione>` con il menù flottante delle sezioni a sinistra, che diventa una barra in alto se lo spazio è poco (`ui/src/screens/settings/`, elenco in `sections.ts`): Modelli, Notifiche, Preferenze, OCR, Info e aggiornamenti. `/settings` apre la prima.

- **Modelli** (`ui/src/screens/models/ModelsSection.tsx`): schede Pronti, Scopri, Motori, Remoti e API; quella aperta è nell'indirizzo (`?tab=remote`). Il vecchio indirizzo `/models` porta qui e la barra laterale non ha più una voce propria. Vedi [modelli-locali.md](modelli-locali.md).
- **Preferenze**: tema (chiaro, scuro, come il sistema), carattere (Inter, System UI, Georgia: nomi propri, non si traducono), dimensione del testo (da 8 a 20 px, con i pulsanti o scrivendo il numero) e lingua. I limiti della dimensione sono in `chat-font-scale.ts` e ripetuti in `index.html`. Stanno nel `localStorage`, quindi valgono per il dispositivo; `index.html` le applica prima del primo disegno. I caratteri sono solo quelli inclusi nell'app o già nel sistema: non si scarica nulla.
- **OCR**: per ora solo la pagina, che dice che la funzione non c'è ancora. Motore e opzioni andranno qui.

## Ambiente Python al primo avvio

L'installer non contiene Python. Al primo avvio la shell crea un ambiente locale con **uv**, incluso nell'installer, da un lockfile fissato (`uv.lock`). È la stessa strada di Unsloth Studio. Python serve agli strumenti, non al backend: estrazione dei documenti, script delle skill, eventuali server MCP Python.

### Flusso

1. **Controlli preliminari**: spazio libero, permessi sulla cartella dati, connessione verso gli indici dei pacchetti.
2. **Python**: uv scarica una build di python-build-standalone, alla versione fissata nel lockfile.
3. **Pacchetti**: `uv sync --frozen` installa esattamente le versioni del lockfile, con gli hash verificati.
4. **Verifica**: un comando di prova importa i pacchetti e avvia il server MCP di estrazione.
5. **Pronto**: la shell lo comunica a pi e alla UI, e i tool Python compaiono.

Durante questi passi la UI mostra una barra di avanzamento e la chat funziona già con i tool che non usano Python.

### Proxy aziendali e reti difficili

Il download al primo avvio è il punto più fragile, soprattutto dietro proxy aziendali e antivirus.

- uv usa le variabili `HTTPS_PROXY` e `NO_PROXY` e, dalla 0.8, anche il proxy fisso scritto nelle impostazioni di Windows e macOS. La configurazione **automatica** di Windows (script PAC o rilevamento WPAD) uv non la legge: la shell la risolve con WinHTTP per `pypi.org`, una volta per processo, e passa il proxy a ogni comando uv (`src-tauri/src/python/proxy.rs`). Le variabili impostate dall'utente hanno sempre la precedenza. Non supportati: proxy con autenticazione NTLM/Kerberos.
- Certificati aziendali: uv parte con `--native-tls`, così usa il negozio certificati del sistema e accetta i proxy con ispezione TLS.
- Mirror configurabili per i pacchetti e per Python (`UV_INDEX_URL`, `UV_PYTHON_INSTALL_MIRROR`), anche via policy aziendale.
- Ritentativi automatici, ripresa dei download e messaggi d'errore chiari, con un pulsante "Riprova" e la diagnostica esportabile.
- **Pacchetto offline** facoltativo per le aziende: uno zip con Python e i wheel, da indicare nelle impostazioni o via policy.

### Aggiornamenti dell'ambiente

- Il lockfile viaggia con l'app. Quando un aggiornamento lo cambia, la shell ricrea l'ambiente in una cartella nuova e passa a quella solo se la verifica riesce.
- Pacchetti pesanti e facoltativi (ad esempio Docling) si installano solo quando l'utente attiva la funzione che li usa.

## Estrazione dei documenti

L'estrazione si fa con pacchetti open source con licenze permissive, senza dipendenze AGPL o commerciali. Gira nel server MCP `aion-extract`, dentro l'ambiente Python, avviato da pi solo quando serve.

| Pacchetto | Licenza | Uso |
| --- | --- | --- |
| [MarkItDown](https://github.com/microsoft/markitdown) | MIT | Conversione in Markdown di PDF, Word, PowerPoint, Excel, HTML, CSV |
| pdfminer.six | MIT | Testo dei PDF, usato da MarkItDown |
| mammoth | BSD-2-Clause | Documenti Word, usato da MarkItDown |
| python-pptx, openpyxl | MIT | PowerPoint ed Excel |
| pypdfium2 | Apache-2.0 / BSD-3-Clause | Pagine PDF renderizzate come immagini, per anteprime e per i modelli con visione; testo veloce come alternativa |
| [Docling](https://github.com/docling-project/docling) | MIT | Facoltativo: impaginazione e tabelle complesse. Pesa di più (modelli e PyTorch), si installa solo su richiesta |

I file Office **allegati in chat** sono già convertiti all'upload da `python/aion_extract/extract_office.py`, con lo stesso meccanismo dei PDF e pacchetti BSD/MIT (mammoth, markdownify, openpyxl, python-pptx; dettagli nel README della cartella). Quelli nella cartella di un progetto sono ancora solo elencati.

Da escludere: pymupdf-layout (non commerciale) e poppler (GPL). pymupdf e pymupdf4llm (AGPL-3.0) sono esclusi da tutto tranne che dall'**estrattore dei PDF caricati in chat** (`python/aion_extract/extract_pdf.py`, avviato dalla shell in `src-tauri/src/extract.rs`), dove sono ammessi per decisione esplicita di progetto, perché il repository è pubblico. Regole:

- versioni fissate: `pymupdf4llm==0.3.4` e `pymupdf==1.28.2` (la 0.3.4 è l'ultima senza `pymupdf_layout` obbligatorio; la 1.28.2 ha pacchetti per tutte e sei le piattaforme);
- **mai** `pymupdf_layout`, né installato né importato;
- non sono in nessun manifest (`pyproject.toml`, `package.json`, lockfile) e **non sono inclusi nell'installer**: li scarica uv al primo PDF, nella cache dell'app (`<dati app>/extract/`);
- `scripts/check_project_constraints.py` controlla che le versioni restino fissate e che `pymupdf_layout` non compaia.

La coppia di versioni è stata provata solo con un `uv run` su questo Mac; le altre cinque piattaforme si verificano con la prima release ([rilascio.md](rilascio.md#da-verificare-alla-prima-release)). Se fallisce, l'alternativa è pypdfium2, con una resa peggiore di titoli e tabelle. La licenza è una decisione aperta: vedi [Decisione aperta](#decisione-aperta-licenza-del-progetto-e-pymupdf).

Licenze verificate su PyPI il 2026-12-14. Vanno verificate anche quelle delle dipendenze transitive, con uno scanner nella CI.

## Modelli LLM

### Provider esterni
- L'utente collega un modello remoto dalla scheda "Remoti" della sezione Modelli delle impostazioni: tipo (OpenAI, Anthropic, Google Gemini, compatibile OpenAI), chiave API, indirizzo (obbligatorio solo per i compatibili) e modello scelto da quelli elencati dal provider. La chiave va nel portachiavi di sistema tramite la shell, mai in un file.
- **Finestra di contesto dei modelli remoti**: è quella dichiarata dal server nell'elenco dei modelli o, per i gateway che elencano solo i nomi, in `/model/info` (LiteLLM) o nella risposta di `/tokenize` (`max_model_len` di vLLM, che AION Router inoltra). L'utente può abbassarla ma non superarla: la shell riporta al massimo del modello (`model_context`) il valore dato a pi. Se il server non la dichiara, il campo resta vuoto e il modulo lo dice; pi in quel caso assume 128K. Lo stesso vale per l'output massimo (16K).
- Una connessione è un modello; si possono avere più connessioni anche dello stesso tipo. Il pulsante "Testa connessione" chiede l'elenco dei modelli al provider (la chiave viaggia in un header, mai nell'URL) e mostra latenza e modelli.
- **Solo modelli AION**: il selettore della chat mostra solo i modelli installati dall'Hub (provider `aion-local`) e le connessioni remote (`aion-remote-*`). Prima di ogni avvio di pi (`pi::provider_env` → `models/pi_config.rs`) la shell toglie da `models.json` i provider non AION, da `settings.json` il modello predefinito estraneo e da `auth.json` ogni credenziale, e rimuove dall'ambiente di pi le variabili delle chiavi dei provider ereditate dal terminale; la UI filtra comunque l'elenco (`isAionProvider`) e la chat non usa mai un modello fuori elenco (`resolveModel`).
- Ogni connessione abilitata si registra in pi come provider personalizzato `aion-remote-<tipo>-<id>` in `models.json`.
  Implementato in `models/remote.rs` e `screens/models/RemoteTab.tsx`. Le connessioni stanno in `remote_models.json` (nessun segreto); `models.json` contiene solo `apiKey: "${AION_REMOTE_KEY_<ID>}"`. Gli indirizzi di rete locale non passano dal proxy di sistema. Al primo avvio una migrazione trasforma il vecchio server On-Premise in una connessione compatibile per modello, mantiene le chiavi OpenAI/Anthropic/Gemini salvate (la scheda chiede di scegliere il modello) ed elimina quelle dei provider non più offerti (OpenRouter, Mistral, Groq, xAI, DeepSeek).
  Implementato come scheda "On-Premise" della schermata Modelli (`models/onprem.rs`, `screens/models/OnPremTab.tsx`), pensata per i server vLLM della rete aziendale: la shell prova `GET <indirizzo>/models` (aggiunge `/v1` se manca), mostra i modelli con contesto e ragionamento, salva la chiave nel portachiavi (voce `onprem`) e scrive in `models.json` il provider `aion-onprem` con `apiKey: "${AION_ONPREM_API_KEY}"`. La chiave è sempre richiesta perché pi ne vuole una; sui server senza autenticazione va bene un valore qualsiasi. Gli indirizzi di rete locale non passano dal proxy di sistema.
- Il modello e il livello di ragionamento si cambiano per ogni chat (`set_model`, `set_thinking_level`).

### Modelli locali: schermate

Le schermate lavorano su un'interfaccia di comandi Tauri. Durante lo sviluppo il contratto si prova con dati simulati e pagine smoke, poi con il motore vero.

| Schermata | Contenuto |
| --- | --- |
| Hardware | RAM totale e libera, GPU e VRAM, spazio su disco, idoneità al fine-tuning |
| Catalogo | Modelli con badge "adatto al tuo PC", "lento" o "non adatto", capacità (tool, visione, ragionamento) e licenza da accettare |
| Download | Barra di avanzamento, pausa e ripresa, verifica dell'hash |
| Modelli installati | Spazio occupato, avvio e arresto, eliminazione, modelli addestrati dall'utente |
| Runtime esistenti | Ollama o LM Studio rilevati sulle porte note (11434 e 1234) |

Comandi Tauri previsti (contratto tra UI e shell): `models_hardware`, `models_catalog`, `models_download_start`, `models_download_pause`, `models_download_status`, `models_installed`, `models_start`, `models_stop`, `models_delete`, `models_detect_runtimes`.

### Modelli locali: motore

- **llama-server** (llama.cpp, MIT) come processo gestito dalla shell, registrato in pi come provider compatibile OpenAI. Build ufficiali di llama.cpp per CPU, Vulkan, CUDA e Metal, scaricate al primo uso con hash verificato. La shell sceglie la build in base all'hardware rilevato.
- **Catalogo** curato in JSON firmato: file GGUF, SHA-256, quantizzazione, requisiti, capacità, licenza. Per i modelli che si possono addestrare anche i pesi safetensors.
- **Download** ripresi dopo le interruzioni, con hash verificato, nella cartella dei modelli. Rispettano proxy e mirror come l'ambiente Python.
- Un modello di chat caricato alla volta, scaricato dalla memoria dopo un periodo di inattività. Un piccolo modello di embedding per la memoria si può tenere accanto.
- I modelli piccoli (3–8 miliardi di parametri) chiamano i tool in modo meno affidabile: la UI indica quali sono testati.
- Ollama e LM Studio già installati si possono usare come provider, senza duplicare i modelli.

## Telemetria

La telemetria è facoltativa e si sceglie al primo avvio (consenso esplicito, GDPR). Non raccoglie mai il contenuto di conversazioni, prompt, file, memoria o chiavi.

| Tipo | Cosa contiene |
| --- | --- |
| Crash | Errori della shell Rust, della UI e dei processi pi o llama-server, con versione e sistema operativo |
| Uso | Contatori anonimi delle funzioni usate, provider e tipo di modello (senza nomi personalizzati), esito delle installazioni |
| Prestazioni | RAM dei processi, tempo di avvio, tempo al primo token, durata del primo avvio dell'ambiente Python |

- Formato OpenTelemetry (OTLP su HTTPS), raccolto dalla shell e inviato a un collector privato di AION, a blocchi e con una coda offline.
- Le durate di turni e tool si ricavano dagli eventi RPC di pi. Il pacchetto `pi-telemetry` definisce gli stessi concetti (span, metriche) se servirà un adattatore dentro pi.
- Identificativo d'installazione casuale, rigenerabile; nessun legame con l'account aziendale.
- Disattivabile in ogni momento dalle Impostazioni, o via policy dall'IT.
- La diagnostica esportabile resta separata: la invia l'utente, quando vuole.

## Fine-tuning dei modelli locali

L'utente può adattare un modello locale ai suoi dati con un fine-tuning LoRA, e poi usarlo come gli altri modelli locali.

### Requisiti

- PC con GPU NVIDIA (CUDA) e almeno 8 GB di VRAM, per QLoRA su modelli da 3 a 8 miliardi di parametri.
- Oppure Mac Apple Silicon con almeno 16 GB di memoria, con MLX.
- Solo CPU: non supportato. GPU AMD su Linux: da valutare.
- La schermata Hardware dice se il PC è adatto prima di scaricare qualsiasi cosa.

### Flusso

1. **Dati**: l'utente sceglie chat, documenti o esempi. L'app prepara le coppie domanda-risposta; quelle generate passano da pi. L'utente le rivede e le corregge prima dell'addestramento.
2. **Modello base**: dal catalogo, solo tra quelli con licenza che permette il fine-tuning, da accettare.
3. **Addestramento**: processo gestito dalla shell, con avanzamento e curva della loss, pausa e annullamento. Il PC resta sveglio durante il lavoro.
4. **Prova**: chat di confronto tra modello base e modello addestrato.
5. **Esportazione**: unione dell'adattatore, conversione in GGUF e quantizzazione con gli strumenti di llama.cpp. Il modello compare tra gli installati.

### Pacchetti

Stanno in un ambiente Python separato (`python-train/`), scaricato solo quando l'utente attiva il fine-tuning: pesa diversi GB, soprattutto per PyTorch e CUDA.

| Pacchetto | Licenza | Uso |
| --- | --- | --- |
| PyTorch | BSD-3-Clause, con componenti Apache-2.0, MIT e altre licenze permissive | Calcolo su GPU |
| transformers, peft, trl, datasets | Apache-2.0 | Modelli, LoRA, addestramento supervisionato, dati |
| bitsandbytes | MIT | Quantizzazione a 4 bit (QLoRA) |
| mlx-lm | MIT | LoRA su Mac Apple Silicon |
| gguf e script di conversione di llama.cpp | MIT | Esportazione in GGUF |
| Unsloth (facoltativo) | Apache-2.0, ma dipende da `unsloth_zoo` (LGPL-3.0) | Addestramento più veloce e con meno VRAM |

Proposta: base con transformers, peft e trl, tutte licenze permissive. Unsloth si aggiunge solo dopo una verifica legale della dipendenza LGPL. Va però notato che la LGPL di solito è accettabile quando il pacchetto si scarica non modificato e si usa con un import.

### Rischi

- Supporto: driver NVIDIA, versioni di CUDA e antivirus sono la prima causa di errori. Servono controlli preliminari e messaggi chiari, come per l'ambiente Python.
- Durata: un addestramento può richiedere ore. Va gestito come lavoro in background ripristinabile.
- Licenze dei modelli base (ad esempio Llama, Gemma, Qwen): vanno mostrate e accettate, e alcune limitano l'uso commerciale.

## Frontend desktop

La UI desktop è un'app **React + Vite** che riusa i componenti di chat-ui di una versione fissata di AION\_Agents. Next.js non serve: non c'è server di rendering e i file sono serviti dalla WebView.

### Come si riusano i componenti senza modificare il pubblico

AION\_Agents sta in `vendor/aion-agent/` come submodule fissato a un commit di `main` (oggi `9edec8a`, che corrisponde al tag `v2.0.0`) e non si modifica mai. Vite compila i componenti direttamente da lì, con alias che sostituiscono le dipendenze del web:

| Import nei componenti | Sostituito con | Perché |
| --- | --- | --- |
| `next/link`, `next/navigation` | Shim in `ui/src/shims/` sul router del desktop (TanStack Router o un router leggero) | Nessun Next nella WebView |
| `next/dynamic` | Shim su `React.lazy` e `Suspense` | Stessa funzione, standard React |
| `@/lib/api/aion` e gli altri client HTTP | Adattatore in `ui/src/backend/`, con le stesse funzioni esportate | Nello spazio personale il backend è pi via IPC. Nello spazio Azienda l'adattatore passa al client originale, con le chiamate fatte dalla shell |
| `@/lib/sse/*` (reducer, tipi, parser dei tool) | Nessuna sostituzione | Si riusano così come sono |
| `@/*` (tutto il resto) | `vendor/aion-agent/chat-ui/*` | Componenti, stili, utilità invariati |

### Adattatore degli eventi

Il cuore del frontend è un modulo che traduce gli eventi di pi negli eventi dello stream di AION, gli stessi che `lib/sse/reducer.ts` già consuma. Così messaggi, card dei tool, markdown e artefatti si disegnano senza cambiare i componenti.

| Evento di pi | Evento di AION |
| --- | --- |
| `message_update` (testo e ragionamento) | Token di testo e di thinking |
| `tool_execution_start` / `tool_execution_end` | Inizio e fine del tool, con input e output |
| `extension_ui_request` (conferma) | Card di approvazione |
| `extension_ui_request` (`input` con titolo `aion-question:`) | Card con le domande dell'agente |
| `agent_settled` | Fine del turno |
| Errori e ritentativi | Messaggio di esito del turno |

L'adattatore è coperto da test con registrazioni reali degli eventi di pi. Si ripetono a ogni aggiornamento di pi o del tag di AION\_Agents.

### Componenti esclusi e schermate nuove

- **Esclusi per sempre**: admin UI e canali. `lib/api/whatsapp.ts`, `lib/api/telegram.ts` e i loro componenti non entrano nel bundle.
- **Esclusi nello spazio personale**: chiavi API e funzioni multiutente (membri e inviti dei progetti), che hanno senso solo su un server. Si nascondono con lo stesso campo `chat_features` usato dal web, che l'adattatore dichiara. Nello spazio Azienda valgono i `chat_features` veri dell'utente, tranne WhatsApp e Telegram, sempre nascosti.
- **Riusati**: editor dei profili (`components/my-profiles/`), progetti (`components/projects/`), automazioni (`components/schedules/`), memoria (`components/user-memory/`). I componenti di login (`AuthShell`, `TwoFactorStep`, `PasswordChecklist`) servono solo per le istanze senza login desktop: negli altri casi il login si fa nella pagina web dell'istanza.
- **Nuovi**: Modelli (provider e locali), Fine-tuning, skill imparate, Impostazioni (con l'indirizzo dell'istanza AION e la telemetria), primo avvio guidato (chiave del provider, ambiente Python, consenso alla telemetria).
- Integrazione col sistema: notifiche native, scorciatoia globale, trascinamento di file sulla finestra, apertura dei file generati con l'app predefinita.

### Rischio principale

`ChatWorkspace.tsx` (6.653 righe) mescola stato, chiamate e layout, e dipende da molte funzioni del backend AION che pi non ha. Riusarlo intero richiede molti stub. L'alternativa è comporre una pagina di chat propria con i componenti più piccoli (messaggi, input, card dei tool, artefatti). La scelta si fa nel prototipo, misurando quanti stub servono.

### Regole di leggerezza

- Virtualizzare la lista dei messaggi e la barra laterale delle chat (ad esempio `@tanstack/react-virtual`).
- Rendere dinamici anche `react-pdf`, `recharts` e `rehype-katex`, oggi caricati in modo statico.
- Niente polling: la UI riceve eventi dalla shell.
- Un budget di bundle in CI: il JavaScript iniziale deve restare sotto una soglia fissata.

## Organizzazione del repository

Tutto sta in un **repository pubblico**, `AION_Desktop`. AION\_Agents si legge come submodule fissato a un tag; pi entra come eseguibile ufficiale a una versione esatta.

```
AION_Desktop/                      (PUBBLICO)
├── vendor/
│   └── aion-agent/                submodule di AION_Agents a un commit di main (9edec8a, v2.0.0), mai modificato
│       └── chat-ui/               unica parte usata: componenti e lib/sse
├── ui/                            app React + Vite
│   ├── src/shims/                 sostituti di next/link, next/navigation, next/dynamic
│   ├── src/backend/               adattatore: pi (spazio personale) e istanza AION (spazio Azienda)
│   └── src/screens/               Login, Modelli, Impostazioni, primo avvio
├── pi/
│   ├── version.json               versione di pi e SHA-256 degli eseguibili per piattaforma
│   ├── extensions/                estensioni TypeScript di AION (permessi, prompt, file, script, memoria, Hermes, progetti)
│   ├── plugins/aion/              plugin incluso nell'app, con le skill di AION scritte da zero
│   └── mcp.json                   server MCP predefiniti
├── python/
│   ├── pyproject.toml, uv.lock    ambiente creato al primo avvio
│   ├── aion_extract/              server MCP di estrazione dei documenti
│   └── train/                     ambiente e script di fine-tuning (pyproject e lockfile propri)
├── src-tauri/                     shell Rust: processi pi, RPC, profili, indice chat, automazioni, login, ambiente Python, modelli locali, telemetria, portachiavi, updater
├── build/                         script di packaging: download di pi e uv, nomi degli installer, latest.json, note di terze parti
└── .github/workflows/             CI, rilascio (bozza di GitHub Release) e firma
```

### Regole

- **Il pubblico non si tocca**: niente PR, niente file copiati senza motivo. Gli adattamenti stanno in `ui/src/shims/` e `ui/src/backend/`.
- **Aggiornare AION\_Agents**: il submodule si sposta a un nuovo tag con una PR. La CI ricompila la UI e fa girare i test dell'adattatore. Se un componente cambia in modo incompatibile, si corregge lo shim o l'adattatore.
- **Aggiornare pi**: una PR cambia `pi/version.json`. La CI scarica gli eseguibili ufficiali, ne verifica gli hash (e, quando la firma sarà attiva, li firma) e fa girare i test di contratto RPC.
- **Patch**: solo come ultima risorsa, in `patches/` con il motivo, riviste a ogni aggiornamento.

## Peso della build

| Parte | Cosa decide il peso | Stima | Contromisura |
| --- | --- | --- | --- |
| Shell Tauri | Codice Rust | 5–15 MB | — |
| pi | Eseguibile ufficiale | 45–59 MB compresso | Una sola variante per piattaforma |
| UI (Vite) | Solo i moduli raggiunti dagli import di chat-ui | Da misurare | Import dinamici, budget di bundle in CI |
| uv e lockfile | Un eseguibile | Circa 15–20 MB, da misurare | — |
| Ambiente Python | Scaricato al primo avvio, non nell'installer | Da misurare con MarkItDown e pypdfium2 | Pacchetti pesanti solo su richiesta |
| llama-server | Build per CPU, Vulkan, CUDA, Metal | Decine di MB per build; CUDA di più | Scaricata solo la build adatta, al primo uso di un modello locale |
| Ambiente di fine-tuning | PyTorch e CUDA | Diversi GB | Scaricato solo se l'utente attiva il fine-tuning |
| Modelli | File GGUF e pesi per l'addestramento | Da 2 a oltre 10 GB ciascuno | Cartella configurabile, eliminazione dalla UI |
| Cartelle non usate di AION\_Agents | `src/`, `admin-ui/`, `website/`, `docs/` | Zero | Il packaging include solo percorsi espliciti |

## Licenze e riservatezza

Un prodotto chiuso basato su pi e sui componenti di AION\_Agents è possibile: MIT e Apache-2.0 permettono opere derivate proprietarie.

### Obblighi

- Includere la licenza MIT di pi ("Copyright (c) 2026 Earendil Inc.").
- Includere i file `LICENSE` e `NOTICE` di AION\_Agents ("AION Agent, Copyright 2026 ASA Computer", con il riferimento a `licenses/DeepResearch-Apache-2.0.txt`).
- Segnalare i file modificati di AION\_Agents, se se ne distribuiscono versioni modificate. Con gli alias di Vite i file originali non si modificano.
- Includere la licenza MIT di llama.cpp con le build di llama-server.
- Una schermata "Licenze di terze parti" generata in automatico dalle dipendenze npm, Rust e Python, compresi gli ambienti scaricati.
- Mostrare e far accettare la licenza di ogni modello prima del download.

### Da escludere

| Dipendenza | Licenza | Problema |
| --- | --- | --- |
| pymupdf, pymupdf4llm | AGPL-3.0 o commerciale | Obbliga a pubblicare il codice dell'app. **Eccezione**: ammessi, fissati a `0.3.4` e `1.28.2`, solo per l'estrattore dei PDF caricati in chat (vedi Estrazione dei documenti) |
| pymupdf-layout | Polyform Noncommercial o commerciale | Vietato l'uso commerciale, **senza eccezioni** |
| poppler (binari) | GPL | Copyleft forte |
| Skill di `config_proprietary/` (docx, pdf, pptx, xlsx) | Non ridistribuibili | Si scrivono skill proprie |
| Codice di Unsloth Studio (`studio/`) | AGPL-3.0 | Solo da leggere, mai da copiare |

Da verificare con un legale: `unsloth_zoo` (LGPL-3.0), se si sceglie Unsloth per il fine-tuning.

### Riservatezza del codice

- Il repository è **pubblico**: tutto il codice, anche quello di Rust, si può leggere. Nulla di ciò che deve restare riservato (chiavi, token, dati di clienti, cataloghi o regole di policy non pubblici) può stare nel repository: va nei secret di GitHub, nel portachiavi del sistema o in un servizio.
- JavaScript, estensioni di pi e codice Python distribuiti si possono leggere. Non contengono segreti.
- Nessuna chiave privata nell'app né nel repository: firme di aggiornamenti e catalogo si verificano con chiavi pubbliche.
- **Chiavi di licenza** firmate con Ed25519 e verificabili offline; la chiave privata sta fuori dal repository.
- Questo documento e i piani del desktop sono pubblici: non vi si scrivono segreti, dati di clienti o accordi commerciali.

### Decisione aperta: licenza del progetto e pymupdf

Il repository è pubblico ma **non ha un file `LICENSE`**: senza, il codice è visibile ma non concesso in licenza a nessuno. Insieme alle note sul «prodotto chiuso» e all'AGPL di pymupdf questo lascia una scelta da fare **prima della distribuzione esterna**, con un parere legale:

- l'estrattore dei PDF usa pymupdf4llm e pymupdf (AGPL-3.0), ammessi perché il repository è pubblico; la sola visibilità però potrebbe non bastare a rispettare l'AGPL (per esempio sul codice sorgente corrispondente di ciò che si distribuisce);
- le strade sono una licenza del progetto compatibile con l'AGPL, oppure sostituire pymupdf con **pypdfium2** o **pdfminer.six** (permissivi, già previsti da questa architettura), con una resa peggiore di titoli e tabelle;
- fino ad allora vale la regola scritta in `CLAUDE.md`: pymupdf e pymupdf4llm solo fissati e solo per l'estrattore, `pymupdf_layout` mai, e nessun pacchetto AGPL nell'installer.

Non blocca le build interne né i test; blocca la distribuzione ai clienti.

## Login con un'istanza AION

Il login è facoltativo e c'è dalla prima versione. Senza login l'app funziona tutta in locale. Con il login l'utente collega l'app all'istanza AION della sua azienda: l'indirizzo si inserisce a mano oppure arriva via policy.

### Cosa offre il login

- **Spazio Azienda**, accanto a quello personale: chat, agenti assegnati e agenti privati dell'utente sull'istanza, usati con il client originale di chat-ui. Qui il backend è il server dell'azienda, non pi: modelli, permessi, memoria, progetti e documenti restano quelli dell'istanza.
- Lo spazio personale resta su pi e non manda nulla al server.
- Le funzioni visibili nello spazio Azienda dipendono dai permessi dell'utente (`chat_features` di `/auth/me`), sempre senza WhatsApp e Telegram.

### Cosa esiste già nel server

Il login per i client desktop esiste già, ma non è ancora in `main`. L'ha scritto Giuseppe La Rocca per AION Cowork, un client desktop in modalità Enterprise, in due PR aperte di AION\_Agents:

| PR | Branch | Contenuto | Stato al 2026-12-14 |
| --- | --- | --- | --- |
| #135 | `enterprise-client-api` | Login desktop via browser (`/auth/desktop/handoff` e `/auth/desktop/exchange`), `GET /v1/client/info`, `POST /auth/refresh`, `POST /auth/logout`, `expires_at` nelle risposte di login, proxy LLM (`/v1/llm/models`, `/v1/llm/chat/completions`) | Aperta, in conflitto con `main` (circa 270 commit indietro), review richiesta |
| #136 | `enterprise-bootstrap` | `GET /v1/client/bootstrap`: profili, skill e server MCP che l'utente può usare, in un unico documento con ETag | Aperta, basata sulla #135 |

Il contratto lato client sta nel repository aion-cowork (`docs/enterprise-api-contract.md`, branch `enterprise-mode`). AION Desktop deve usare lo stesso contratto e non scriverne uno suo.

In `main` c'è invece l'**identità per app di terze parti** (`src/auth/app_identity.py`, `docs/security/app-identity.md`): forward-auth (`GET /auth/verify`), app registrate dagli admin con una credenziale `aionapp_…` e token on-behalf-of. È pensata per app web ospitate accanto ad AION, dietro un reverse proxy, e non va bene per il desktop: richiede un segreto dell'app, che in un installer distribuito non si può proteggere, e richiede comunque una sessione di chat già ottenuta.

### Metodi di accesso

Prima dell'accesso la shell chiama `GET /v1/client/info`, pubblico (PR #135): prodotto, versione, `api_version`, modalità di login, `login_url` e `features.desktop_login`. Serve anche a verificare l'indirizzo inserito dall'utente.

Password, 2FA, SSO Microsoft e SSO Google passano tutti dalla stessa strada: la pagina di login web dell'istanza, aperta nel **browser di sistema**, con PKCE e ritorno su loopback (RFC 8252).

1. La shell genera `code_verifier`, `challenge` (SHA-256 in base64url, 43 caratteri) e `state` casuali.
2. Apre un ascolto temporaneo su `http://127.0.0.1:<porta casuale>/callback`.
3. Apre nel browser `<login_url>?desktop=1&state=…&challenge=…&redirect=http://127.0.0.1:<porta>/callback`.
4. La pagina di chat-ui fa il login come sempre: password, 2FA, SSO, migrazioni. Se l'utente è già collegato nel browser, propone "Continua come…".
5. A login finito chat-ui chiama `POST /auth/desktop/handoff` con il proprio token e riceve un codice monouso (60 secondi, `kind=desktop_handoff`, non riscattabile da `/auth/sso/exchange`). Poi porta il browser su `<redirect>?code=…&state=…`.
6. La shell controlla `state`, chiude l'ascolto e chiama `POST /auth/desktop/exchange` con `code` e `code_verifier`. Riceve un token di sessione nuovo, con `expires_at`. Un verifier sbagliato brucia il codice.

Vantaggi rispetto alla finestra di login dentro l'app:

- Lo SSO Google funziona: il login è nel browser vero, quindi niente errore `disallowed_useragent`.
- Lo SSO Microsoft rispetta l'accesso condizionale di Entra e riusa la sessione già aperta nel browser.
- L'app non vede mai la password, e 2FA e stati di migrazione SSO restano nella pagina web, già fatti.
- Non serve intercettare `/login/sso#code=…` nella WebView, e `_validate_return_to` resta com'è: il loopback riguarda solo il passaggio finale verso l'app.

Da sapere:

- Per default il server accetta solo `http://127.0.0.1|localhost|[::1]:<porta>/callback`. Se l'IT imposta `AION_DESKTOP_REDIRECT_ALLOWLIST`, il default si spegne e il confronto è esatto: una porta casuale non passa più. Va scritto nella guida per l'IT.
- `login_url` viene da `chat_base_url()`: in produzione `AION_PUBLIC_CHAT_URL` deve essere impostato.
- Istanze senza `features.desktop_login`: la shell mostra solo nome utente, password e 2FA dentro l'app, con `POST /auth/login` e `/auth/2fa/verify` (già in `main`). Niente SSO su queste istanze (vedi Decisioni aperte).

Da verificare nel prototipo (la PR non li ha provati):

- SSO reale Microsoft e Google, 2FA e `sso_link_required` nel flusso desktop;
- ascolto su loopback con antivirus e firewall aziendali.

### Sessione

- Il token sta nel portachiavi, mai nella WebView. Tutte le chiamate all'istanza passano dalla shell (plugin HTTP di Tauri), che aggiunge `Authorization: Bearer`. Così non servono modifiche alla configurazione CORS del server.
- Il token dura `AION_CHAT_AUTH_TOKEN_TTL_SEC` (7 giorni per default). Con la PR #135 la shell lo rinnova prima della scadenza con `POST /auth/refresh`, che accetta un token valido e ne restituisce uno nuovo. L'utente rifà il login solo se l'app resta spenta oltre la scadenza.
- Il logout chiama `POST /auth/logout` e cancella il token dal portachiavi. Il logout è stateless: il server non revoca i token, e uno copiato resta valido fino alla scadenza.
- Stati da gestire: se una chiamata risponde `password_change_required`, `sso_link_required` o `mfa_enrollment_required`, l'app riapre la pagina di login nel browser, che li gestisce già.

### Modifiche al server

L'unica modifica al repository pubblico per la prima release è **unire la PR #135** (e la #136, se si sceglie di usarla). Il codice c'è già, ma va riallineato a `main`: le pagine di login di chat-ui sono cambiate da allora.

Prima di unirla va concordato con chi segue AION Cowork che il contratto vale per entrambi i client. La descrizione va tenuta generica ("login per client desktop"), senza riferimenti ai piani di AION Desktop.

### Altre modifiche al server desiderate (non nella prima release)

Toccano anch'esse il repository pubblico:

1. Token revocabili: la #135 aggiunge il rinnovo, ma né rinnovo né logout revocano un token già emesso.
2. Permesso `local_model` in `access_grants`, per decidere quali modelli locali si possono avviare.
3. Un documento `/.well-known/aion` per trovare il server a partire dal dominio o dall'email. `/v1/client/info` verifica un indirizzo già inserito, ma non lo trova.

Anche queste, se si decidono, vanno proposte come normali funzioni del server.

### PC gestiti

L'IT può distribuire impostazioni via MDM (Intune, GPO, profili macOS): indirizzo dell'istanza, provider consentiti, mirror dei pacchetti Python, aggiornamento automatico. La policy del client è solo consultiva: le regole che contano restano sul server.

## Riferimento: Unsloth Studio

[Unsloth](https://github.com/unslothai/unsloth) (circa 84k stelle) ha già un'app desktop molto vicina a quella proposta: shell Tauri, ambiente Python creato al primo avvio con uv, llama-server per i modelli. Va solo letto: la parte `studio/` è AGPL-3.0 e non se ne può copiare codice in un prodotto chiuso.

| Parte | Scelta di Unsloth | Cosa prendiamo per AION Desktop |
| --- | --- | --- |
| Shell | `studio/src-tauri`, Tauri \~2.12 | Stessa scelta |
| Plugin | tray, single-instance + deep-link, autostart, updater (minisign), notification, clipboard, dialog, window-state | Stesso insieme, più portachiavi |
| Installer | NSIS con WebView2 bootstrapper incluso, più dmg, deb, AppImage | Stessa scelta |
| Python | Creato con uv al primo avvio da `install.ps1` / `install.sh` | Stessa strada, ma solo per gli strumenti: il backend è pi |
| Moduli Rust | `install.rs`, `preflight/`, `desktop_backend_owner.rs`, `windows_job.rs`, `diagnostics/` | Stesse responsabilità: controlli preliminari, proprietario dei processi, Job Object, diagnostica |
| Frontend | React + Vite, TanStack Router, @tanstack/react-virtual | React + Vite e virtualizzazione; componenti di chat-ui |
| Inferenza | `core/inference/llama_cpp.py` gestisce llama-server | llama-server gestito dalla shell Rust |
| Addestramento | Unsloth con PyTorch | transformers, peft e trl; Unsloth facoltativo dopo la verifica legale |

Lezioni principali:

- Il backend locale deve avere un unico proprietario, la shell, che ne controlla avvio, salute e chiusura.
- I controlli preliminari (spazio, rete, proxy, antivirus) vanno fatti prima di creare l'ambiente, con messaggi chiari.
- La diagnostica esportabile riduce molto il supporto.
- Le pagine "smoke" del frontend permettono di testare la UI senza backend: utili anche per le schermate dei modelli locali con dati simulati.

## Roadmap a fasi

&#91;embedded content: roadmap di AION Desktop · 5 fasi, 4 gate\]

Il diagramma incorporato descrive il piano precedente e va aggiornato secondo questa tabella.

| Fase | Contenuto | Gate |
| --- | --- | --- |
| 0. Prototipo | Shell Tauri che avvia `pi --mode rpc`, una chat in streaming disegnata con i componenti di chat-ui, chiave nel portachiavi | Chat completa su Windows; RAM di shell, WebView e pi misurata |
| 1. Chat completa e profili | Shim e adattatore degli eventi, barra laterale e ricerca, cambio di modello, card di approvazione, estensione dei permessi, editor dei profili e profili tradotti in opzioni di pi | Funzioni incluse equivalenti a chat-ui; due chat parallele con profili diversi; test dell'adattatore verdi |
| 2. Login e spazio Azienda | PR #135 unita sul server; login nel browser con PKCE e ritorno su loopback, rinnovo del token, token nel portachiavi, spazio Azienda con il client originale | Login riuscito con password e 2FA e con entrambi gli SSO su un'istanza di test; token mai fuori dal portachiavi |
| 3. Python, plugin e MCP | Ambiente al primo avvio con uv, server `aion-extract`, plugin e skill (prima parte **fatta**: plugin `aion`, import, scelta per agente), server MCP dei plugin (**fatto**) e catalogo AION, `run_skill_script` | Primo avvio riuscito su rete normale, dietro proxy con ispezione TLS e con pacchetto offline |
| 4. Funzioni di AION in locale | `aion-memory`, `aion-learning`, progetti locali, pianificatore delle automazioni | Memoria e skill imparate verificate contro i casi di test di AION; automazione eseguita con app in tray e dopo un riavvio |
| 5. Modelli locali | Schermate e motore: catalogo firmato, download, llama-server per hardware, modelli di embedding | Chat con tool su un modello locale testato, su PC con sola CPU, con GPU NVIDIA e su Mac |
| 6. Fine-tuning | Ambiente di addestramento su richiesta, preparazione dei dati, LoRA, esportazione in GGUF | Un modello addestrato ed esportato su GPU NVIDIA e su Mac, usato in chat |
| 7. Beta | Installer firmati, updater, telemetria con consenso, diagnostica, licenze di terze parti | Prima beta installata da utenti esterni senza assistenza |

La prima release esce dopo la beta, con tutte le fasi. Le fasi 4 e 5 dipendono solo dalla 3 e possono procedere in parallelo con persone diverse. La fase 6 richiede la 5 (catalogo e llama-server). Fino alla fase 5 la memoria usa embedding del provider o solo FTS.

Rischio di perimetro: con memoria, automazioni, modelli locali e fine-tuning la prima release è molto più grande di un'app di chat. Se i tempi stringono, la fase 6 è la prima candidata a uscire in un aggiornamento successivo.

## Decisioni aperte

| Decisione | Opzioni | Proposta | Da decidere entro |
| --- | --- | --- | --- |
| Integrazione di pi | Eseguibile ufficiale in modalità RPC, controllato dalla shell; SDK dentro un server TypeScript scritto da noi | RPC: pi resta l'unico backend, nessun server da scrivere né porta da aprire | Inizio fase 0 |
| Pagina di chat | Riusare `ChatWorkspace.tsx` con gli stub; comporre una pagina propria con i componenti più piccoli | **Chiusa (rivista)**: si monta `ChatWorkspace` intero, con `MainShell` e `app/page.tsx` del vendor, senza modificarli. La pagina propria era stata scelta perché `ChatWorkspace` (6.662 righe) richiede circa 93 export in 9 moduli `@/lib/api`, 6 `fetch` dirette e `pushState`; ma comporla a mano significava copiare composer, bolla e lista messaggi, che non seguono più gli aggiornamenti del vendor. Soluzione: un **backend locale nella WebView** (`ui/src/backend/local/`): `apiBase()` restituisce un'origine sentinella e un wrapper di `window.fetch` risponde a quelle richieste con una tabella di route (pi + indice in memoria). Il client HTTP originale (`lib/api/*`) resta quindi quello del vendor e non servono stub funzione per funzione; una route sconosciuta risponde 404 JSON. Si rivaluta a ogni aggiornamento di chat-ui | Chiusa |
| Processi pi | Uno per conversazione attiva; uno solo che cambia sessione | Uno per conversazione, con limite K e chiusura dopo N minuti | Fine fase 0, dopo la misura della RAM |
| Server MCP per profilo | File di progetto di pi con fiducia concessa dalla shell; estensione che registra solo i server scelti | **Chiusa**: estensione `aion-plugins` con `registerMcpServer` per agente, come per le skill | Chiusa |
| Token OAuth dei server MCP | Lasciare che pi li scriva in `mcp-auth.json` nella cartella di configurazione; portarli nel portachiavi della shell | **Chiusa**: portachiavi. `--no-mcp` più estensione `aion-mcp`, che avvia il codice MCP di pi con un archivio `credentials` proprio, scritto nel portachiavi tramite il canale privato (vedi Server MCP dei plugin) | Chiusa |
| Cosa offre il login | Spazio Azienda con chat e agenti dell'istanza; solo identità, con gli agenti aziendali eseguiti da pi in locale | Spazio Azienda con il client originale: niente da riscrivere e permessi già applicati dal server. La seconda opzione ha già un supporto nel server, aperto: `/v1/client/bootstrap` (PR #136) e il proxy LLM (PR #135), la strada di AION Cowork | Inizio fase 2 |
| Login desktop sul server | Unire la PR #135 dopo il riallineamento a `main`; scrivere una modifica nostra | Unire la #135, concordando il contratto con AION Cowork: senza, lo SSO Google non si può fare | Inizio fase 2 |
| Istanze senza login desktop | Solo password e 2FA dentro l'app; anche SSO Microsoft in una finestra incorporata | Solo password e 2FA: la finestra incorporata ha rischi non verificati con l'accesso condizionale di Entra | Inizio fase 2 |
| Memoria e Hermes | Riscrittura in TypeScript come estensioni di pi; codice Python di AION riusato come server MCP | Riscrittura: il codice Python dipende dal database e dal livello LLM di AION, e chiamerebbe i modelli senza passare da pi | Inizio fase 4 |
| Embedding per la memoria | Provider esterno; modello locale su llama-server; solo FTS | Provider se disponibile, altrimenti modello locale piccolo, con FTS come riserva | Inizio fase 4 |
| Automazioni ad app chiusa | Solo con app aperta o in tray; pianificatore del sistema operativo | App in tray con avvio automatico al login | Inizio fase 4 (deciso e realizzato: `docs/piano-automazioni.md`; voci OS di risveglio fuori dalla v1) |
| Telemetria | Collector OpenTelemetry di AION; servizio esterno per i crash (ad esempio Sentry) | Collector OpenTelemetry privato | Prima della beta |
| Pacchetti di fine-tuning | transformers, peft e trl; Unsloth (dipendenza LGPL) | transformers, peft e trl; Unsloth dopo la verifica legale | Inizio fase 6 |
| Esecuzione di codice | Solo script delle skill; `codemode` di pi; sandbox Python | Solo script delle skill nella prima release | Fase 3 |
| Catalogo dei modelli locali | Quali modelli di chat e di embedding, quali quantizzazioni | Da scegliere testando i tool su modelli di 3–14 miliardi di parametri, con licenze adatte anche al fine-tuning | Inizio fase 5 |
| Firma del codice Windows | Certificato EV; firma cloud (Azure Trusted Signing) | Firma cloud, più semplice in CI | Prima della prima beta |

Altre domande senza proposta: modello di licenza commerciale del desktop (gratuito, a pagamento, freemium), canale di distribuzione (sito, Microsoft Store) e lingua dell'interfaccia al lancio.
