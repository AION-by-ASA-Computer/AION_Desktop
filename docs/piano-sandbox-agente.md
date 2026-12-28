# Piano di implementazione: Workspace Python dell'agente e modifica sicura dei documenti

Dec 18, 2026 · Bozza per revisione (rev. 3, con gli esiti della Fase 0) · Riferimenti: [architettura.md](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/docs/architettura.md), [piano-browser-integrato.md](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/docs/piano-browser-integrato.md)

## Obiettivo

Dare all'agente di AION Desktop un **posto di lavoro ordinato** dove scrivere ed eseguire i propri script, senza cambiare il modello di permessi attuale. Resta valido quanto scritto in [architettura.md](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/docs/architettura.md) e in [permissions/mod.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/permissions/mod.rs#L14-L16): **è consenso, non isolamento**. Non introduciamo jail di processo, VM o container: l'agente continua a lavorare sul computer reale, con le autorizzazioni che l'utente concede.

Il piano permette all'agente di:

1. **Scrivere ed eseguire script Python** nel `workspace/` della chat, con una `.venv` di sessione gestita dal binario `uv` già incluso nell'app, invece di spargere script e pacchetti nel sistema.
2. **Installare pacchetti Python** solo nella `.venv` della chat, senza mai toccare il Python di sistema dell'utente né l'ambiente condiviso dell'app.
3. **Modificare documenti dell'utente** (Word `.docx`, Excel `.xlsx`, PowerPoint `.pptx`, CSV, PDF) leggendo l'originale dal percorso reale, generando il risultato nel `workspace/` e applicandolo all'originale con il tool `apply_file`: **backup automatico ("Ripristina originale")**, sostituzione atomica e gestione dei **file aperti in Office**.

> [!IMPORTANT]
> Non è una sandbox di sicurezza. Uno script approvato può fare tutto ciò che può fare l'utente, come oggi. Il valore di questo piano è **ordine e controllo** (dove finiscono script, pacchetti e file temporanei; come si modifica un documento in modo reversibile), non il contenimento di un agente ostile.
>
> Tutti i componenti rispettano i vincoli di [CLAUDE.md](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/CLAUDE.md): nessuna modifica al binario `pi`, nessun codice da Unsloth Studio (`studio/`, AGPL), nessuna dipendenza con licenza incompatibile con un prodotto closed-source, chiavi API solo nel portachiavi di sistema.

---

## Sintesi delle scelte

| Aspetto | Scelta | Motivo |
| :--- | :--- | :--- |
| **Permessi** | **Invariati**: `permissions::decide` come oggi. Ogni script (`python …`, qualunque comando non riconosciuto come sola lettura) chiede conferma in *Chiedi approvazione* e in *Auto*; passa senza chiedere solo in *Accesso completo* | Coincide con il codice attuale (`decide` in Full, `decide_command` altrimenti): nessuna regola nuova da scrivere e testare |
| **Chi esegue `bash`** | **pi, come oggi**, tramite `createBashToolDefinition` + `spawnHook` in [aion-permissions.ts](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/pi/extensions/aion-permissions.ts) | Senza jail non serve delegare l'esecuzione a Rust: lo `spawnHook` basta per sistemare l'ambiente |
| **Ambienti Python** | **Due ambienti**: `shared-env` condiviso (app + set base "Office & Data", installato in **copia** e in sola lettura) e `.venv` di sessione in `sessions/<dir>/.venv/` (pacchetti extra della sola chat) | La chat non può rompere l'ambiente dell'app né le altre chat con un `pip install`; la `.venv` di sessione sparisce con la chat |
| **Variabili d'ambiente** | **Denylist attuale** (chiavi dei provider, `AION_*`) **+ override** delle sole variabili Python/uv e dei temporanei | Un `env_clear()` rompe molti programmi su Windows e il lavoro nei progetti allegati (git, npm); l'obiettivo è l'ordine, non l'isolamento |
| **Modifica documenti utente** | **Lettura dal percorso reale → generazione in `workspace/` → tool `apply_file`** (backup in `.backups/` + validazione + sostituzione atomica) | L'agente può riprovare lo script N volte senza toccare l'originale; nessun file a 0 byte; Undo in 1 clic |

---

## Architettura

```mermaid
flowchart LR
    subgraph PI["Processo pi (RPC)"]
        EXT["aion-permissions (gate + spawnHook)"]
        BASH["bash (figlio di pi)"]
    end

    subgraph SHELL["Shell Tauri (Rust)"]
        GATE["permissions::decide (invariato)"]
        PY["python::envs (uv, shared-env, .venv)"]
        PKG["python::packages (sandbox_install)"]
        COMMIT["documents::apply (apply_file + backup + lock)"]
    end

    subgraph FS_CHAT["Cartella chat: sessions/<radice>/"]
        WS["workspace/"]
        VENV[".venv/"]
        BAK[".backups/"]
    end

    subgraph FS_APP["<app_data>/python/"]
        SHARED["shared-env/ (copia, sola lettura)"]
        CACHE["uv-cache/"]
    end

    DOC["Desktop/Offerta.docx"]

    EXT -->|"1. tool_call"| GATE
    EXT -->|"2. spawnHook: PATH, VIRTUAL_ENV, TMP"| BASH
    BASH -->|"script e output"| WS
    BASH -->|"import"| VENV
    VENV -.->|".pth"| SHARED
    BASH -.->|"legge (permesso come oggi)"| DOC
    EXT -->|"3. sandbox_install"| PKG --> VENV
    PKG --> CACHE
    EXT -->|"4. apply_file"| COMMIT
    COMMIT -->|"snapshot"| BAK
    COMMIT -->|"sostituzione atomica (dopo la card)"| DOC
```

### Layout su disco ([layout.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/layout.rs))

```text
<app_data>/
  python/
    uv-python/                  CPython standalone scaricato una sola volta da uv
    uv-cache/                   Cache dei wheel di uv
    shared-env/                 Ambiente CONDIVISO: set base "Office & Data" + tool interni.
                                Installato con UV_LINK_MODE=copy e --compile-bytecode, file marcati
                                in sola lettura, controllato all'avvio. Mai scritto dall'agente.
    shared-constraints.txt      `uv pip freeze` di shared-env, rigenerato a ogni sua installazione:
                                vincolo di risoluzione per sandbox_install
  sessions/
    <root_id>/
      uploads/<uuid>/<name>     Allegati caricati in chat
      workspace/                cwd di pi e degli script: .py, file in lavorazione, .tmp/, .cache/
      .venv/                    Ambiente della chat (pacchetti extra); vede shared-env tramite .pth
      .backups/                 Snapshot degli originali prima di apply_file
      .pi/<chat_id>.jsonl       Contesto LLM di pi
```

> [!TIP]
> `.venv/` e `.backups/` iniziano con un punto e stanno fuori da `workspace/` e `uploads/`: l'allowlist di [files.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/files.rs#L229-L235) li nasconde già al pannello file e all'asset protocol, e la cancellazione della chat rimuove l'intera cartella `<root_id>/`.
>
> L'estrattore PDF (`python/aion_extract/`, che usa pymupdf) **non** entra in `shared-env`: continua con `uv run --with` come oggi, così pymupdf resta confinato all'unico uso consentito e non diventa importabile dagli script dell'agente.

---

## Dettaglio dei sottosistemi

### 1. Ambienti Python con `uv` (`src-tauri/src/python/`)

1. **Unificazione di `uv`**: la ricerca del binario oggi in [extract.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/extract.rs#L80-L95) (`bundled_uv`, `uv_candidates`) passa in un modulo condiviso; `UV_CACHE_DIR` e `UV_PYTHON_INSTALL_DIR` puntano a `<app_data>/python/`, così l'interprete (versione fissata, es. 3.12) si scarica una volta sola.
2. **`shared-env` (ambiente condiviso)**:
   * Creato al primo uso della funzione o all'aggiornamento dell'app, con il set base a licenza permissiva (MIT / BSD / Apache-2.0 / HPND): `openpyxl`, `python-docx`, `python-pptx`, `pypdfium2`, `markitdown`, `Pillow`, `matplotlib`, `pandas`. Così Office, PDF e grafici ([charts/SKILL.md](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/pi/plugins/aion/skills/charts/SKILL.md)) funzionano offline e senza attese per chat.
   * **Installato con `UV_LINK_MODE=copy` e `--compile-bytecode`** (Fase 0: ~30–37 s a cache fredda, ~330 MB). Su Windows e Linux il default di uv è `hardlink`: i file installati sarebbero gli stessi file della `uv-cache`, e quindi delle `.venv` delle chat che installano lo stesso pacchetto. Il rischio è confermato: `fsutil hardlink list` mostra lo stesso `numpy/__init__.py` condiviso tra la `uv-cache`, la `.venv` di una chat e un'altra venv. Uno script che scrive su un file di `site-packages` in una chat modificherebbe anche l'ambiente dell'app. Con la copia, `shared-env` non condivide file con nessuno; il costo è una tantum.
   * **`.pyc` precompilati** (`--compile-bytecode`): con i file in sola lettura e `PYTHONDONTWRITEBYTECODE=1`, Python non può salvare il bytecode e ricompilerebbe i moduli a ogni import.
   * **File marcati in sola lettura** da Rust (`FILE_ATTRIBUTE_READONLY` su Windows, `chmod a-w` su macOS/Linux): una scrittura o una cancellazione accidentale (`open(..., "w")` o `os.remove` su una libreria) fallisce con `PermissionError`. Non ferma uno script deciso a farlo: protegge dagli incidenti, che sono il caso reale. **L'attributo va riapplicato dopo *ogni* installazione o aggiornamento**: uv sovrascrive comunque i file in sola lettura e lascia scrivibili quelli nuovi. Rust imposta l'attributo direttamente (con `attrib` servono ~6,5 s).
   * **Controllo di integrità** sui file elencati nei `RECORD`: all'avvio **solo le dimensioni** (~0,26 s su ~5.900 file); l'hash completo (~5 s) gira in background o dalla diagnostica. Se qualcosa non torna, `shared-env` viene ricreato da zero.
   * **`shared-constraints.txt`**: dopo ogni installazione di `shared-env`, Rust salva `uv pip freeze` di `shared-env` in `<app_data>/python/shared-constraints.txt`, usato da `sandbox_install` (punto 4).
3. **`.venv` di sessione, creata in modo *lazy***:
   * Creata al primo `bash` o `sandbox_install` della chat (`uv venv --python <ver> --no-project <session>/.venv`), non all'apertura della chat. Creazione della venv vuota: ~0,4 s.
   * Un file `.pth` nel suo `site-packages` aggiunge il `site-packages` di `shared-env` **dopo** quello della chat: lo script vede il set base senza reinstallarlo, e un pacchetto installato nella chat ha la precedenza. Verificato nella Fase 0: gli import non rallentano (~3 s contro ~3,5 s di una venv normale).
   * Modalità di link della `.venv` di sessione: **`hardlink` (default)**. Il caso peggiore (uno script modifica un file di una libreria) corrompe la `uv-cache` e le altre chat con lo stesso pacchetto, **non** `shared-env`; rimedio: `uv cache clean <pkg>` + reinstallazione. Se si vuole azzerare anche questo rischio: `copy` anche qui, al costo dello spazio per chat.
4. **Tool `sandbox_install` per pacchetti extra** (`packages: string[]`):
   * Eseguito da Rust **in due passi**, perché uv non vede i pacchetti raggiunti tramite `.pth`: con un semplice `uv pip install` reinstallerebbe nella chat pandas e numpy, per giunta senza `.pyc` (import ~6,5 s).
     1. **Risoluzione**: `uv pip compile --only-binary :all: -c shared-constraints.txt` sui pacchetti richiesti. Le versioni già in `shared-env` diventano vincoli; un conflitto (es. `numpy<2`) o un pacchetto senza wheel fallisce qui con un messaggio chiaro di uv, che viene restituito al modello.
     2. **Installazione**: `uv pip install --python <session>/.venv --no-deps --only-binary :all: --compile-bytecode` dei soli pacchetti risolti **assenti** da `shared-env`. Verificato: per `seaborn` installa solo seaborn (~2 s).
   * `--only-binary :all:` in entrambi i passi rifiuta le `sdist`, che eseguirebbero `setup.py` all'installazione.
   * Non usare `uv pip check` sulla sola `.venv`: non vede `shared-env` e dà falsi errori di dipendenze mancanti.
   * **Blocklist** in Rust allineata a `FORBIDDEN_PACKAGES` di [check_project_constraints.py](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/scripts/check_project_constraints.py#L62): `pymupdf`, `pymupdf4llm`, `pymupdf-layout`, `poppler`, `unsloth`, più eventuali restrizioni IT.
   * **Permessi**: `sandbox_install` è un tool nuovo, quindi oggi `decide` lo tratterebbe come sconosciuto (`ask_unknown`). Va aggiunta una regola esplicita coerente con il resto: chiede in *Chiedi approvazione* e in *Auto* (card dedicata: *"AION vuole installare `reportlab` nell'ambiente di questa chat"*), passa in *Accesso completo*.
   * **Decisione aperta (licenze)**: stabilire se il vincolo di licenza vale anche per i pacchetti installati a runtime su richiesta dell'utente. Se sì, una blocklist non basta (serve un'allowlist o un controllo dei metadati di licenza del wheel); se no, la blocklist minima sopra va scritta come scelta consapevole.

### 2. Ambiente di `bash` (`spawnHook` in `aion-permissions.ts`)

Si parte dall'ambiente che `bash` riceve oggi (già senza chiavi dei provider e senza `AION_*`) e si **aggiungono o sovrascrivono** solo queste variabili:

* **Python / uv**:
  * `VIRTUAL_ENV` = `<session>/.venv`; `PATH` con `<session>/.venv/Scripts` (o `bin`) in testa, poi la cartella di `uv`.
  * `UV_CACHE_DIR` = `<app_data>/python/uv-cache`, `UV_PYTHON_INSTALL_DIR` = `<app_data>/python/uv-python`.
  * `PYTHONNOUSERSITE=1`, `PIP_REQUIRE_VIRTUALENV=true`, `PYTHONDONTWRITEBYTECODE=1`, `PYTHONIOENCODING=utf-8`.
* **Temporanei e cache**: `TMP`, `TEMP`, `TMPDIR` = `<session>/workspace/.tmp` (creata prima); `MPLCONFIGDIR` = `<session>/workspace/.cache/matplotlib`.
* **Windows / Git Bash**: **nessuna variabile aggiuntiva**. La conversione automatica dei path di Git Bash funziona (`/c/...`, `--out=/c/...` e `/tmp/...` arrivano a CPython come `C:/...`), e un Git Bash avviato da zero monta `/tmp` sulla cartella di `TMP`, quindi con il redirect anche `/tmp` finisce in `workspace/.tmp`. Le istruzioni di [aion-prompt.ts](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/pi/extensions/aion-prompt.ts) chiedono comunque path nella forma `C:/Users/...`.

**Volutamente escluso `MSYS_NO_PATHCONV=1`**: la Fase 0 ha mostrato che rompe `python /c/...`, `git -C /c/...` e i path `/tmp`.

**Volutamente esclusi**, perché romperebbero il lavoro nelle cartelle allegate (progetti di codice):

* `UV_PROJECT_ENVIRONMENT`: farebbe installare un `uv sync` / `uv run` dentro un progetto dell'utente nella `.venv` della chat invece che in quella del progetto.
* `UV_NO_CONFIG`: ignorerebbe la configurazione uv dei progetti dell'utente.
* `HOME` / `USERPROFILE` schermati e `env_clear()`: git perderebbe `.gitconfig` e il credential manager; molti programmi Windows si rompono senza `APPDATA`, `LOCALAPPDATA`, `PROGRAMDATA`, `USERNAME`.

### 3. Flusso dei documenti dell'utente (`apply_file` + Ripristina originale)

Per modificare un file sul Desktop (es. `C:/Users/Mario/Desktop/Offerta.docx`):

1. **Lettura**: lo script legge l'originale dal percorso reale, con le autorizzazioni di oggi, e scrive il risultato in `workspace/Offerta.docx`.
2. **Verifica nel workspace**: la skill integrata `office-documents` (`pi/plugins/aion/skills/`) e [aion-prompt.ts](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/pi/extensions/aion-prompt.ts) guidano l'agente a controllare il file generato prima di proporlo.
3. **Applicazione con il tool `apply_file`**:
   * Parametri: `{ source: "Offerta.docx", destination: "C:/Users/Mario/Desktop/Offerta.docx", summary: "Aggiunta tabella prezzi a pag. 3" }`.
   * **Validazioni in Rust (`src-tauri/src/documents/apply.rs`)**:
     1. `source` dentro `sessions/<dir>/workspace/` (`resolve_inside`), file regolare non vuoto; per `.docx`/`.xlsx`/`.pptx` archivio ZIP OpenXML integro.
     2. **L'originale non è cambiato** da quando l'agente l'ha letto (hash o mtime registrati alla lettura): altrimenti si sovrascriverebbero modifiche fatte nel frattempo dall'utente.
     3. `destination` passa per `permissions::decide` come una scrittura (`Access::Write`), con le stesse regole di `write`/`edit`: in Auto passa senza card in una cartella allegata, altrove la card mostra nome, percorso, riepilogo e le opzioni **Sostituisci (con backup)** · **Salva come copia** · **Rifiuta**.
   * **Backup**: prima di sovrascrivere, Rust copia l'originale in `sessions/<dir>/.backups/<uuid>` e lo registra nella tabella `file_backups` di `index.db`. La card di completamento in chat offre **"Ripristina originale"** (`documents_restore_backup(conversation_id, backup_id)`).
   * **Sostituzione atomica**: scrittura su un file temporaneo nella stessa cartella, poi `ReplaceFileW` su Windows, `rename` su macOS/Linux. `ReplaceFileW` conserva ACL, attributi e data di creazione (il `rename` perde, per esempio, l'attributo nascosto), ma **non l'identità del file**: l'identificativo NTFS cambia sia con `ReplaceFileW` sia con il `rename` (verificato nella Fase 0). Se OneDrive conservi cronologia versioni e link di condivisione va verificato a mano nel Gate della Fase 2.
   * **Nota FFI**: il parametro `lpBackupFileName` di `ReplaceFileW` va passato come puntatore nullo; con una stringa vuota la chiamata fallisce con errore 3 (`ERROR_PATH_NOT_FOUND`).
   * **File aperto in Office**: controllo preventivo del file proprietario `~$Offerta.docx`. Il blocco tipico di Word/Excel (condivisione Read, ReadWrite o None) fa fallire `ReplaceFileW` con `ERROR_SHARING_VIOLATION` (errore 32) in modo pulito: l'originale resta intatto e il file temporaneo resta, quindi va rimosso o riusato al nuovo tentativo. Breve retry (3 × 250 ms, per i lock brevi di OneDrive), poi stato `file_locked` con **"Riprova (dopo aver chiuso il file)"** o **"Salva come copia (`Offerta (1).docx`)"**. Il lavoro non si perde.
4. **Fedeltà dei documenti**: `openpyxl` e `python-docx` scartano in silenzio ciò che non conoscono (grafici, immagini, pivot, macro di `.xlsm` senza `keep_vba`). La skill `office-documents` lo dichiara, preferisce modifiche mirate all'XML quando il documento contiene questi elementi, e il `summary` della card riporta cosa è cambiato.

> [!NOTE]
> `apply_file` è una **convenzione guidata da skill e prompt**, non un vincolo: senza jail, uno script approvato può ancora scrivere direttamente sul Desktop. La card del comando resta il controllo.

---

## Piano di sviluppo

### Fase 0: Spike tecnico ✅ completata

Misure su Windows 11 con uv 0.10.9 e CPython 3.12, Windows Defender attivo.

| # | Attività | Stato |
| :--- | :--- | :--- |
| 0.1 | `.venv` di sessione con `.pth` verso `shared-env` usando il CPython di uv: precedenza dei pacchetti, `uv pip install` nella chat con dipendenze già presenti in `shared-env` | ✅ Completata |
| 0.2 | Tempi e spazio: creazione `.venv` vuota, `shared-env` con `copy`, installazione di un pacchetto extra in `hardlink`, con Windows Defender attivo | ✅ Completata |
| 0.3 | Sola lettura di `shared-env`: comportamento di `open(..., "w")`, di uv e del controllo di integrità | ✅ Completata |
| 0.4 | Git Bash + CPython di uv con `MSYS_NO_PATHCONV=1` e i comandi abituali dell'agente | ✅ Completata (variabile scartata) |
| 0.5 | `ReplaceFileW` su un file del Desktop sincronizzato da OneDrive, con e senza il file aperto in Word | ✅ Completata (cronologia OneDrive da verificare a mano nel Gate della Fase 2) |

**Esiti**

| Tema | Esito | Conseguenza sul piano |
| :--- | :--- | :--- |
| `shared-env` in copia | ~30–37 s a cache fredda, ~330 MB. Rischio hardlink confermato: `fsutil hardlink list` mostra lo stesso `numpy/__init__.py` condiviso tra `uv-cache`, `.venv` di una chat e un'altra venv | `UV_LINK_MODE=copy` confermato, **più `--compile-bytecode`**: con i file in sola lettura e `PYTHONDONTWRITEBYTECODE=1` Python ricompilerebbe a ogni import |
| Sola lettura | `FILE_ATTRIBUTE_READONLY` fa fallire con `PermissionError` scrittura e cancellazione accidentali. uv però sovrascrive i file in sola lettura e lascia scrivibili quelli nuovi | Riapplicare l'attributo dopo **ogni** installazione o aggiornamento, direttamente da Rust (`attrib` impiega ~6,5 s) |
| Integrità | Solo dimensioni dei file nei `RECORD`: ~0,26 s su ~5.900 file; hash completo ~5 s | All'avvio solo dimensioni; hash in background o dalla diagnostica |
| `.venv` di sessione con `.pth` | Funziona, chat prima di `shared-env`. Venv vuota in ~0,4 s; import ~3 s contro ~3,5 s di una venv normale | Confermata |
| `uv pip install` nella chat | uv non vede i pacchetti raggiunti tramite `.pth`: reinstalla pandas e numpy nella chat, senza `.pyc` (import ~6,5 s) | `sandbox_install` in due passi: `uv pip compile -c shared-constraints.txt`, poi `uv pip install --no-deps --compile-bytecode` dei soli pacchetti assenti (`seaborn`: solo seaborn, ~2 s). Conflitti e pacchetti senza wheel falliscono al primo passo con un messaggio chiaro. `uv pip check` sulla sola `.venv` dà falsi errori |
| Git Bash | `MSYS_NO_PATHCONV=1` rompe `python /c/...`, `git -C /c/...` e i path `/tmp`. Senza, la conversione automatica funziona (`/c/...`, `--out=/c/...`, `/tmp/...` → `C:/...`); un Git Bash avviato da zero monta `/tmp` sulla cartella di `TMP` | `MSYS_NO_PATHCONV` rimossa; il prompt chiede comunque path `C:/...` |
| `ReplaceFileW` | Con il file aperto in Word/Excel (condivisione Read, ReadWrite o None) fallisce in modo pulito con errore 32 e il file temporaneo resta. Conserva attributi e data di creazione (il `rename` perde l'attributo nascosto), ma l'identificativo NTFS cambia sia con `ReplaceFileW` sia con il `rename`. FFI: `lpBackupFileName` nullo, non stringa vuota (errore 3) | Corretta la descrizione della sostituzione atomica; cronologia versioni OneDrive nel Gate della Fase 2 |

### Fase 1: Runtime `uv`, ambienti Python e ambiente di `bash` ✅ implementata

Codice in `src-tauri/src/python/` (`mod.rs`, `shared.rs`, `session.rs`, `packages.rs`), regola in `permissions/mod.rs`, canale in `permissions/gate.rs`, tool e `spawnHook` in `pi/extensions/aion-permissions.ts`, card `packages` nella UI. Scelte prese in implementazione:

* **Ambiente di `bash` per chat**: le variabili non viaggiano nella risposta `hello` (una volta per processo pi, mentre pi serve tutte le chat) ma con **ogni `bash` autorizzato** (`env` nella risposta `allow`), calcolate per la chat attiva.
* **`shared-env` al primo uso**: si avvia in background al primo `bash` della prima chat; all'avvio dell'app si controlla (e si ripara) solo se esiste già. `sandbox_install` aspetta che sia pronto.
* **`sandbox_install`**: card con i soli "Consenti una volta" / "Nega" (ogni elenco è una decisione nuova). L'operazione `install` della shell esegue solo un elenco approvato dalla regola, una volta. Blocklist validata anche in *Accesso completo*; aggiunto `pymupdfb` (metà binaria di PyMuPDF); un test Rust la tiene allineata a `FORBIDDEN_PACKAGES`.
* **Cache uv**: la vecchia `<app_data>/extract/uv-cache` (e `uv-python`) viene rimossa all'avvio; la prima estrazione PDF dopo l'aggiornamento riscarica i pacchetti.

Verifiche eseguite: test unitari; test end-to-end con il pi reale su Windows (`bash` riceve `TMP` della chat e le variabili Python, nessuna chiave dei provider, card `packages`, pacchetto bloccato rifiutato); test con `uv` reale (`--ignored`): `sys.prefix` della chat, import del set base tramite `.pth`, `seaborn` installato da solo senza numpy, `numpy<2` rifiutato alla risoluzione. Da verificare a mano nell'app: `uv sync` in un progetto allegato e cancellazione della chat con `.venv/`.


| # | Attività | File principali |
| :--- | :--- | :--- |
| 1.1 | Modulo condiviso per `uv`, `uv-python`, `uv-cache` sotto `<app_data>/python/`; `extract.rs` lo riusa | `src-tauri/src/python/mod.rs`, [extract.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/extract.rs), [layout.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/layout.rs) |
| 1.2 | `shared-env`: installazione in copia con `--compile-bytecode`, sola lettura riapplicata dopo ogni installazione, `shared-constraints.txt`, controllo di integrità (dimensioni all'avvio, hash in background) e ricreazione | `src-tauri/src/python/shared.rs` |
| 1.3 | `.venv` di sessione *lazy* con `.pth`, pulizia di `workspace/.tmp` | `src-tauri/src/python/session.rs`, [files.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/files.rs) |
| 1.4 | Variabili Python/uv/temporanei nello `spawnHook` (la shell le comunica nella risposta `hello`, come già fa con `hide`) | [aion-permissions.ts](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/pi/extensions/aion-permissions.ts), [permissions/gate.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/permissions/gate.rs) |
| 1.5 | Tool `sandbox_install` in due passi (`uv pip compile -c shared-constraints.txt`, poi `uv pip install --no-deps` dei soli pacchetti assenti; `--only-binary :all:`, blocklist) e sua regola in `decide` | `src-tauri/src/python/packages.rs`, [permissions/mod.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/permissions/mod.rs) |

**Gate Fase 1**: dentro `bash`, `sys.prefix` punta a `sessions/<dir>/.venv` e il set base è importabile; un `uv sync` in un progetto allegato usa ancora la `.venv` del progetto; nessuna chiave dei provider in `os.environ`; eliminando la chat sparisce anche `.venv/`; un `pip install` nella chat non cambia `shared-env`.

### Fase 2: `apply_file`, backup e skill Office (1–1,5 settimane)

| # | Attività | File principali |
| :--- | :--- | :--- |
| 2.1 | Migrazione `index.db` (tabella `file_backups`) e cartella `.backups/` | `src-tauri/src/store/schema.rs`, [layout.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/layout.rs) |
| 2.2 | `documents::apply`: validazione OpenXML, controllo dell'originale invariato, backup, `ReplaceFileW` / `rename`, rilevamento `file_locked` | `src-tauri/src/documents/apply.rs` |
| 2.3 | Tool `apply_file` collegato a `permissions::decide` (`Access::Write`) e opzione "Salva come copia" sulla card | `pi/extensions/aion-permissions.ts`, [permissions/mod.rs](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/src-tauri/src/permissions/mod.rs) |
| 2.4 | Comando `documents_restore_backup` e pulsante **"Ripristina originale"** | `src-tauri/src/documents/commands.rs`, `ui/src/chat/` |
| 2.5 | Skill `office-documents` (`docx`, `xlsx`, `pptx`, limiti di fedeltà) e aggiornamento di [charts/SKILL.md](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/pi/plugins/aion/skills/charts/SKILL.md) e [aion-prompt.ts](file:///c:/Users/ACOLOMBO/OneDrive%20-%20AION/Desktop/Progetti/AION_Desktop/pi/extensions/aion-prompt.ts) | `pi/plugins/aion/skills/office-documents/SKILL.md` |

**Gate Fase 2**: modifica end-to-end di un `.docx` e di un `.xlsx` sul Desktop (chiuso e aperto in Word/Excel su Windows, anche su OneDrive), integrità verificata, ripristino dell'originale in 1 clic; **verifica manuale** che, dopo `apply_file` su un file sincronizzato da OneDrive, cronologia versioni e link di condivisione restino (l'identificativo NTFS del file cambia).

#### Fase 2 ✅ implementata

Scelte fatte durante l'implementazione (branch `sandbox-workspace`, non ancora committata):

* **Modulo** `src-tauri/src/documents/`: `apply.rs` (validazione, controllo "originale invariato", backup, sostituzione atomica, lock), `mod.rs` (tabella `file_backups`), `commands.rs` (`documents_restore_backup`).
* **Originale invariato**: lo script legge l'originale dentro `bash`, quindi la shell non vede la lettura. Si usano due controlli: l'originale non deve essere più recente del file generato (tolleranza 2 s) e la sua impronta (dimensione + data) presa all'approvazione deve essere identica al momento della sostituzione. Errore `file_changed` al modello: rileggere e rigenerare.
* **Validazione**: sorgente dentro il workspace (percorso canonico), file regolare non vuoto, **stessa estensione** della destinazione; per i formati OpenXML ZIP leggibile con `[Content_Types].xml` e CRC di ogni voce verificato; per i PDF intestazione `%PDF-`. Una destinazione che non esiste viene creata, senza backup.
* **Permessi**: nuova regola `apply_file` in `permissions::decide` (scrittura della destinazione, nessun permesso "in questa chat": ogni sostituzione è una decisione a sé); nuove scelte `copy` e `retry`. Il gate registra l'approvazione (sorgente, destinazione, modalità, impronta) e l'operazione `apply` la consuma; resta valida solo durante il ciclo "file bloccato".
* **Backup**: copia in `sessions/<dir>/.backups/<uuid>.<ext>`, riga in `file_backups` (schema v4) scritta **prima** della sostituzione: se la registrazione fallisce, l'originale non viene toccato. Niente chiave esterna verso `conversations` (il primo turno può precedere la riga della chat): le righe vengono cancellate da `conversations::delete`.
* **Lock**: file proprietario di Office (`~$nome`, `~$` + nome senza i primi due caratteri, `.~lock.nome#`) considerato solo se ancora aperto da Office (apertura esclusiva fallita); errori 32/33/1175 ritentati 3 × 250 ms; errore 1176 gestito rimettendo al suo posto il file nuovo o la copia di backup.
* **UI**: card `apply` (percorso reale, file generato, riepilogo) e `locked`; sotto il turno `AppliedDocuments` elenca i documenti applicati con **Ripristina originale** (l'id del backup viaggia nella riga `Backup id:` del risultato del tool). Lo stato "già ripristinato" è tenuto solo finché la chat è aperta.
  Un documento applicato ha **una sola scheda**: clic per leggerlo nel pannello a destra, **Apri** (file vero, con l'app predefinita), **Scarica**, **Ripristina originale**. Il file generato da cui proviene non ha più una scheda propria: fornisce il contenuto al lettore, che legge solo file della chat (`documentPreviews`, `chat/lib/turn-output-files.ts`). Mostra quindi la versione dell'agente: modifiche successive fatte in Word si vedono con Apri, e dopo un ripristino la lettura dalla scheda si disattiva. Due `apply_file` sullo stesso file nello stesso turno danno una scheda, con il primo backup.
* **Skill**: `pi/plugins/aion/skills/office-documents/SKILL.md` (registrata in `plugins_builtin.rs`); aggiornate `charts/SKILL.md` (Python della chat, set base, `sandbox_install`) e `aion-prompt.ts` (i documenti nelle cartelle allegate passano da `apply_file`). In seguito la skill è stata divisa in tre, una per formato: `docx`, `xlsx`, `pptx`.

* **Dopo il primo collaudo**: (1) a fine turno ogni documento ha una scheda lunga (tipo, nome, cartella) che lo fa scaricare con un dialogo di salvataggio; i documenti scritti sono registrati in `applied_documents` (schema v5) e la WebView passa solo l'id del record, mai un percorso. (2) Con un modello piccolo (`AION-Qwen4-35B-A3B`) l'agente, dopo un `apply_file` riuscito, rileggeva la richiesta come nuova e creava `Documento di test 2.docx`, `3`… (la sessione pi conteneva un solo messaggio utente). Il risultato del tool ora dice `Created` / `Replaced` / `Saved as a copy` e che il file è finito; skill e linee guida chiedono di controllare una volta se la destinazione esiste, di non inventare nomi numerati e di chiudere con la risposta finale.

Verifiche: test Rust di `documents::`, regola e gate; test end-to-end con il vero pi `apply_file_replaces_a_document_after_asking`; test UI della card e del parser. Restano da fare a mano i punti del Gate (Word/Excel aperti, OneDrive: cronologia versioni e link di condivisione).

### Fase 3: Policy IT, diagnostica e rifinitura (1 settimana)

| # | Attività | Dettagli |
| :--- | :--- | :--- |
| 3.1 | Policy IT (`HKLM\SOFTWARE\Policies\AION\Desktop` / `sandbox-policy.json`) | Mirror PyPI interno (`UV_INDEX_URL`), blocco dei pacchetti extra da internet, set base offline in zip |
| 3.2 | Compatibilità Antivirus / Defender / SmartScreen | `uv` + `.venv` + `shared-env` senza falsi positivi né rallentamenti eccessivi |
| 3.3 | Diagnostica e CI | Stato di `shared-env` nella diagnostica; `check_project_constraints.py` controlla anche la blocklist di `sandbox_install` |

**Revisione del perimetro**: l'app è pensata per utenti singoli che la installano sul proprio PC (anche in azienda), non per parchi macchine gestiti. Della Fase 3 si fa solo la parte **proxy aziendale**; policy IT (registro/GPO, pacchetto offline), diagnostica in UI, impostazioni utente e collaudo antivirus sono rimandati.

#### Proxy aziendale ✅ implementato

* La uv distribuita (0.13.x) legge già da sola `HTTPS_PROXY`/`NO_PROXY` e il proxy **fisso** di Windows (uv #15221, agosto 2025); i certificati aziendali sono coperti da `UV_NATIVE_TLS=1` (Fase 1).
* Mancava la configurazione **automatica** (script PAC, rilevamento WPAD), la più diffusa in azienda: `src-tauri/src/python/proxy.rs` chiede a Windows (WinHTTP, `WinHttpGetProxyForUrl`) il proxy per `pypi.org`, una volta per processo con timeout di 5 s per passo, e `apply_uv_state` lo passa a ogni comando uv come `HTTPS_PROXY`/`HTTP_PROXY` (più `NO_PROXY` dalla lista di eccezioni). Vale anche per l'estrattore PDF.
* Nessun intervento se l'utente ha già impostato una variabile proxy, se Windows non ha configurazione automatica o se lo script risponde `DIRECT`.
* Limiti: un solo proxy per tutti gli host di uv (risolto per `pypi.org`); proxy con autenticazione NTLM/Kerberos non supportati da uv.
* Verifiche: test delle conversioni (liste proxy ed eccezioni di Windows) e test reale su Windows con uno script PAC servito da `localhost` ed eseguito da WinHTTP.

---

## Limiti noti (accettati per ora)

| Limite | Nota |
| :--- | :--- |
| **Nessun isolamento** | Uno script approvato può leggere e scrivere ovunque possa l'utente, come oggi. Il controllo è la card del comando. |
| **"Consenti in questa chat" su un comando esatto** | Il grant (`GrantKind::Command`) confronta il testo del comando. Se l'agente riscrive `analizza.py` nel workspace e rilancia `python analizza.py`, non c'è una nuova card. Soluzione futura: legare il grant all'hash dello script. |
| **`apply_file` è una convenzione** | Uno script approvato può scrivere direttamente sul Desktop senza backup. Skill e prompt guidano verso `apply_file`. |
| **Hardlink nelle `.venv` di sessione** | Modificare un file di una libreria in una chat corrompe la `uv-cache` (non `shared-env`). Rimedio: `uv cache clean <pkg>`. |
| **Sola lettura di `shared-env`** | Protegge dagli incidenti, non da uno script che rimuove l'attributo; il controllo di integrità all'avvio ripara. |
| **Backup legati alla chat** | Eliminando la chat si eliminano anche i suoi `.backups/` (e quindi il "Ripristina originale"). Valutare un tetto di spazio. |

## Rischi principali e mitigazioni

| Rischio | Mitigazione |
| :--- | :--- |
| **Path Git Bash (`/c/...`) vs Python Windows (`C:\...`)** | Conversione automatica di Git Bash lasciata attiva (verificata nella Fase 0: `/c/...`, `--out=/c/...` e `/tmp/...` arrivano a CPython come `C:/...`); path con `/` (`C:/Users/...`) nelle istruzioni. `MSYS_NO_PATHCONV=1` scartata perché rompe `python /c/...`, `git -C /c/...` e `/tmp` |
| **OneDrive blocca brevemente il file durante la sync** | Retry 3 × 250 ms su `ERROR_SHARING_VIOLATION` prima di mostrare "File aperto in un altro programma" |
| **L'agente usa `apply_file` per file di codice** | Skill e descrizione del tool: `edit`/`write` per testo e codice, `apply_file` per documenti binari/Office generati da script nel `workspace/` |
| **Conflitti di versione tra `shared-env` e `.venv` di sessione** | `sandbox_install` risolve con le versioni di `shared-env` come vincoli (`-c shared-constraints.txt`): un pacchetto che chiede una versione diversa (es. `numpy<2`) fallisce alla risoluzione con un messaggio chiaro di uv, restituito al modello, e non arriva mai nella `.venv`. Nessun doppione di numpy/pandas con ABI diversa |
| **`shared-env` lasciato scrivibile dopo un aggiornamento** | uv sovrascrive i file in sola lettura e crea file nuovi scrivibili: Rust riapplica l'attributo dopo ogni installazione; il controllo di integrità all'avvio rileva le modifiche |
