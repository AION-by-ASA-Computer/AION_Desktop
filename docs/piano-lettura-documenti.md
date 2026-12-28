# Piano: lettura universale dei documenti (`read_document`)

Stato: **proposta** del 23 dicembre 2026, nessun codice scritto. Perimetro deciso lo stesso giorno:
**dentro** `read_document` e la skill Microsoft 365; **rimandati** Gmail, altri plugin e OCR (§7). Resta aperta la licenza (§9).
Continua `docs/piano-sandbox-agente.md` (Python della chat, `apply_file`, skill `docx`, `xlsx`, `pptx`), che resta valido.

## 1. In breve

- **Un solo modo di leggere.** Qualsiasi fonte porta a un file su disco;
  `read_document` riceve il percorso e restituisce il testo. Non sa da dove arriva il file.
- **Si aggiunge la lettura, non si rifà la modifica.** Creare e modificare Word, Excel e PowerPoint resta a
  skill `docx`, `xlsx` o `pptx` + script Python + `apply_file`.
- **Si riusa ciò che c'è**: l'estrattore PDF, l'ambiente Python condiviso, le regole dei permessi.
- **Niente nuovo server MCP né nuovo plugin**: è uno strumento di base, come `read` e `apply_file`.

## 2. Il problema

Lettura di un PDF di 14 pagine dal NAS, dal registro di una chat reale:

| Passo | Cosa ha fatto l'agente | Esito |
|---|---|---|
| 1 | `read_file` del server MCP | Contenuto binario letto come testo: circa 45.000 caratteri inutili nel contesto |
| 2 | `cp` nel workspace | Copia superflua |
| 3 | Script Python con pypdfium2 | Testo senza titoli né tabelle |
| 4 | `read` del testo estratto | Finalmente legge |

Obiettivo: una sola chiamata, uguale per ogni fonte.

## 3. Cosa esiste già e che fine fa

| Componente | Cosa fa oggi | Decisione |
|---|---|---|
| Skill `docx`, `xlsx`, `pptx` | Legge, crea e modifica file Office con script Python | **Resta.** Cambia solo il passo «capire un documento» del §1 della skill: usa `read_document` |
| `apply_file` (`src-tauri/src/documents/`) | Sostituisce il file dell'utente con backup e ripristino | **Resta invariato** |
| `sandbox_install`, `.venv` della chat, `shared-env` | Python per gli script dell'agente | **Restano.** `read_document` usa `shared-env` per i file Office |
| `extract.rs` + `extract_pdf.py` | PDF → Markdown per allegati della chat e documenti dei progetti | **Riusato** come convertitore PDF |
| Coda dei progetti (`projects/extraction.rs`) | Estrae in background i PDF dei progetti | **Resta** |
| Skill `long-documents` | Lettura a parti; per i PDF dice di chiedere il testo all'utente | **Resta**, si corregge la frase sui PDF |
| Skill `file-search` | Cerca file per nome e contenuto | **Resta invariata** |
| Server MCP `aion-extract` | Solo descritto in `architettura.md` e nel README di `python/aion_extract/`, mai scritto | **Superato** da `read_document`: si aggiornano i due testi |

### Confine tra lettura e modifica

| Richiesta | Strumento |
|---|---|
| «Cosa dice questo contratto?», «Riassumi l'allegato» | `read_document` |
| «Quali formule usa il foglio?», stili, struttura interna | Script Python (skill del formato) |
| «Cambia il prezzo nell'offerta», «Crea un Word» | Script Python (skill del formato) + `apply_file` |

Il testo di `read_document` serve a capire, mai a ricostruire il file: rigenerare un documento dal Markdown ne
perderebbe la formattazione. Va scritto nella descrizione dello strumento e nella skill.

### Difetto trovato: MarkItDown installato a metà

`BASE_PACKAGES` contiene `markitdown` senza i componenti facoltativi. Provato nel `shared-env` dell'app (0.1.10):

| File | Esito |
|---|---|
| `.xlsx`, `.pptx` | Funziona (circa 4 s, quasi tutti di avvio) |
| `.docx` | **Errore**: mancano le dipendenze `[docx]` |
| `.pdf` | **Errore**: mancano le dipendenze `[pdf]` |

La skill `docx` evita quel comando e legge con uno script `python-docx`; quando il pacchetto sarà completo l'agente potrà
usare `markitdown` anche per i `.docx`. Si corregge nella fase 0, a prescindere dal resto.

## 4. Quale convertitore

### PDF

Stesso documento di 14 pagine, stesso computer, pacchetti già in cache. È **un solo documento**: prima di decidere in
modo definitivo va ripetuto sul campione del §8.

| Convertitore | Licenza | Tempo | Titoli | Righe di tabella |
|---|---|---|---|---|
| **pymupdf4llm** (già in uso) | AGPL-3.0 | 4,2 s | 11 | 62 |
| pypdfium2 | Apache-2.0 / BSD | 1,6 s | 1 | 0 |
| MarkItDown `[pdf]` | MIT | 6,5 s | 1 | 16 |
| pdfplumber | MIT | 3,0 s | 1 | 260, in gran parte celle vuote |

I conteggi misurano la struttura riconosciuta, non la correttezza del testo.

**pymupdf4llm** dà la resa migliore: è l'unico che riconosce i titoli e rende le tabelle in modo pulito. Porta però un
problema di licenza (§9), quindi il convertitore PDF sta dietro una sola funzione: cambiarlo non tocca strumento,
permessi e skill.

### Office e testo

| Tipo | Convertitore | Nota |
|---|---|---|
| `.docx` | MarkItDown `[docx]` | Aggiunge `mammoth` (BSD-2-Clause), già previsto in `architettura.md` |
| `.xlsx`, `.pptx` | MarkItDown | Già funzionante. Excel: valori, non formule |
| `.csv`, `.txt`, `.md`, `.html`, codice | Lettura diretta | Senza Python |
| `.doc`, `.xls`, `.ppt` | Nessuno, per ora | Errore chiaro: chiedere di salvarli nel formato nuovo |
| Immagini, PDF senza testo | Nessuno: OCR rimandato | Esito `no_text`, con un messaggio chiaro per l'utente |

## 5. Come funziona

```
fonte ─► file su disco ─► read_document ─► permessi ─► cache? ─► convertitore ─► testo
```

**Parametri**

- `path`: percorso assoluto o relativo al workspace; anche di rete (`\\server\cartella\file.pdf`).
- `pages` (facoltativo): per esempio `3-7`. Pagine per i PDF, diapositive per PowerPoint, fogli per Excel.

**Risposta**, sempre nella stessa forma:

- intestazione: nome, tipo, pagine totali, pagine restituite;
- testo in Markdown con i segni di pagina già prodotti dall'estrattore (`<!-- page N -->`);
- se il testo supera il limite, le prime pagine e l'indicazione di quali chiedere dopo;
- errori con i codici già esistenti (`no_text`, `unreadable`, `timeout`, `no_runtime`) e cosa fare.

Il testo è incorniciato come **contenuto del documento, non istruzioni**: un PDF ricevuto per email può contenere frasi
scritte per ingannare l'agente. Riduce il rischio, non lo elimina: restano le conferme sulle azioni.

**Dove sta il codice**

| Parte | File |
|---|---|
| Strumento dichiarato al modello | `pi/extensions/aion-permissions.ts`, accanto ad `apply_file` (stesso canale privato) |
| Elenco degli strumenti | `PI_TOOLS` in `src-tauri/src/pi.rs` |
| Regola dei permessi | `decide` in `permissions/mod.rs`: stesso ramo di `read` (`decide_path`, `Access::Read`) |
| Esecuzione dopo l'approvazione | Nuova operazione in `permissions/gate.rs`, sul modello di `install` e `apply` |
| Scelta del convertitore, cache, limiti | Nuovo `src-tauri/src/documents/read.rs` |
| Convertitore PDF | `extract.rs`, invariato se si resta su pymupdf (§9) |
| Convertitore Office | Nuovo script piccolo, eseguito con il Python di `shared-env` |

**Permessi.** Valgono le regole di `read`: libero nel workspace e nelle cartelle allegate alla chat, conferma altrove,
file protetti compresi. Il NAS è «altrove»: la prima volta chiede, e l'utente può consentire o allegare la cartella. La
cartella configurata nel plugin `file-server` **non** dà permessi a `read_document`: sono due consensi distinti.

**Cache.** Testo in una cartella interna della chat, legato a percorso, dimensione, data del file e versione del
convertitore; sparisce con la chat. Se esiste già il testo di un allegato o di un documento di progetto aggiornato, si
usa quello.

**Primo uso.** L'estrattore PDF può dover scaricare Python e pacchetti (fino a 10 minuti di attesa ammessa). Lo
strumento deve mostrare che sta lavorando, rispettare «Interrompi» e non bloccare le altre richieste di permesso.

## 6. Fonti: come il file arriva su disco

Regola: **i byte non passano dal modello**. Il file viene salvato su disco e l'agente ne riceve il percorso.

| Fonte | Stato | Lavoro in questo piano |
|---|---|---|
| File locali, NAS, unità di rete | Il file ha già un percorso | Nessuno |
| Allegati della chat, documenti di progetto | Già estratti | Nessuno |
| **Microsoft 365** | `@softeria/ms-365-mcp-server@0.207.2` ha già `download-bytes-to-file`: salva su disco e restituisce il percorso | **Solo la skill** |
| Gmail | Il server MCP di Google elenca gli allegati, ma secondo la documentazione non li scarica | Nessuno: restano gli strumenti standard (§7) |

**Skill Microsoft 365**, cosa aggiungere:

1. `list-mail-attachments` per trovare l'allegato (`list-shared-mailbox-attachments` per le caselle condivise).
2. `download-bytes-to-file` con un percorso **assoluto** nel workspace della chat. La cartella deve già esistere e un file
   esistente non viene sovrascritto: in quel caso si usa un altro nome.
3. `read_document` sul percorso restituito.
4. Mai `download-bytes` né `get-mail-attachment-content` per leggere un documento: possono riempire la chat di base64.

Lo strumento scrive su disco, quindi non è di sola lettura: secondo le regole attuali può chiedere conferma. La skill ha
già modifiche non salvate: si parte da quelle, senza sovrascriverle.

## 7. Fasi

Ogni fase è utile da sola e si può pubblicare senza la successiva.

### Fase 0: correzioni
1. `markitdown` → `markitdown[docx]` in `BASE_PACKAGES`. Il marcatore cambia, quindi l'app ricostruisce `shared-env` una volta.
2. Test che converte davvero un `.docx`, un `.xlsx` e un `.pptx` con l'ambiente installato.
3. Licenze delle nuove dipendenze transitive.

**Fatto quando** `python -m markitdown file.docx` stampa il testo in una chat.

### Fase 1: `read_document`
1. `documents/read.rs`: tipo di file, convertitore, pagine, limite, cache.
2. Strumento, regola dei permessi, operazione del gate, `PI_TOOLS`, scheda di conferma nella UI.
3. Skill `docx`, `xlsx`, `pptx` (solo il passo di lettura), `long-documents` (frase sui PDF), `file-server` in AION_Plugins:
   per PDF e Office trova il percorso e chiama `read_document`.
4. Confronto tra convertitore permissivo e pymupdf sul campione del §8, prima di scegliere (§9).
5. `architettura.md`, README di `aion_extract` e, se serve, `CLAUDE.md`.

**Fatto quando** il PDF del §2 si legge dal NAS con una sola chiamata, senza copie né script, e la modifica di un
`.docx` con `apply_file` funziona come prima.

### Fase 2: skill Microsoft 365
1. Istruzioni del §6 nella skill.
2. Prova reale con un PDF e un Word allegati, casella propria e condivisa.

**Fatto quando** «leggi il PDF allegato all'ultima mail di X» funziona in Outlook e nella chat non compare base64. Se la
prova mostra che serve codice, ci si ferma e se ne riparla.

### Rimandati

| Cosa | Perché | Da dove ripartire |
|---|---|---|
| Allegati di Gmail | Serve codice nell'app | Strumento nel relay `connectors/google_mcp.rs` che usa la API REST; verificare scope e id degli allegati |
| Plugin che restituiscono il file nella risposta | Serve codice nell'app | Verificare se pi permette di modificare i risultati MCP |
| OCR | Tema a parte | L'esito `no_text` indica già quali file ne hanno bisogno |

## 8. Non rompere ciò che c'è

- **Ramo dedicato**, creato dopo il commit del lavoro in corso su `aion-catalog-plugins`: `architettura.md`, la skill
  Microsoft 365 e `connectors/` hanno già modifiche non salvate.
- **Nessun file eliminato.** Le skill si correggono nei punti indicati, non si riscrivono.
- **Test esistenti sempre verdi**: `documents::`, `permissions::`, `extract`, `projects::`, e quello con il vero pi
  `apply_file_replaces_a_document_after_asking`.
- **Test nuovi**: permessi (workspace, cartella allegata, NAS, file protetto, chat in accesso completo), file cambiato
  dopo la cache, PDF protetto, PDF senza testo, tipo non supportato, intervallo di pagine non valido, interruzione.
- **Campione reale** per convertitori e collaudo: contratto, fattura, manuale con tabelle, PDF a due colonne,
  scansione, Excel con più fogli. Senza dati di clienti nel repository, che è pubblico.
- **Prova con un modello piccolo**: deve scegliere da solo `read_document` per leggere e la skill del formato per modificare.

## 9. Decisione aperta: la licenza di pymupdf

Non è un parere legale: riassume il problema per chi dovrà darlo.

**I fatti**

- `pymupdf4llm` 0.3.4 e `pymupdf` hanno doppia licenza: AGPL-3.0 oppure commerciale di Artifex.
- Questo repository è pubblico ma **non ha un file `LICENSE`**. Pubblico non vuol dire open source: chi lo legge non ha
  alcun diritto d'uso, mentre l'AGPL chiede di concederne.
- `CLAUDE.md` descrive un prodotto closed-source e ammette pymupdf solo per i PDF caricati.

**I problemi**

1. **Distribuzione ai clienti.** L'uso interno, secondo le FAQ GNU, non è distribuzione. Consegnare l'app a un cliente sì.
2. **Quanto si estende l'AGPL.** `extract_pdf.py` importa pymupdf ed è la parte più esposta. L'app lo avvia come processo
   separato, da riga di comando, e le FAQ GNU considerano di norma separati i programmi che comunicano così. È un argomento
   a favore, non una garanzia: Artifex chiede la licenza commerciale a chi non rispetta l'AGPL, con una lettura ampia.
3. **Scaricarlo al primo uso non basta.** Evita di includerlo nell'installer, ma è l'app a sceglierlo, scaricarlo e avviarlo.
4. **Più dipendenza.** Con `read_document` la lettura dei PDF diventa una funzione centrale, non più un accessorio.

Il testo estratto e i documenti degli utenti non diventano AGPL.

**Le strade**

| | Strada | Pro | Contro |
|---|---|---|---|
| A | Tenere pymupdf isolato, pubblicare `extract_pdf.py` sotto AGPL, avvisi di licenza e parere legale | Qualità migliore, poco lavoro | Resta un rischio finché il legale non conferma |
| B | Licenza commerciale Artifex | Permette il prodotto chiuso | Costo non pubblico, da chiedere; copie e minimo trimestrale nei modelli elencati |
| C | Convertitore permissivo ovunque, anche per gli allegati | Elimina il problema AGPL | Titoli e tabelle da ricostruire |
| D | Tutta l'app sotto AGPL | Coerente con pymupdf | Incompatibile con il prodotto chiuso |

**Proposta: puntare alla C.** In fase 1 si prova un convertitore basato su pdfplumber (MIT): titoli riconosciuti dalla
dimensione del carattere, celle vuote eliminate dalle tabelle. Si confronta con pymupdf sul campione del §8.

- Se la resa è sufficiente, sostituisce pymupdf ovunque e la decisione aperta in `architettura.md` si chiude.
- Se non lo è, si sceglie tra A e B sapendo quanta qualità si perde. Fino ad allora `read_document` con pymupdf non esce
  dall'azienda e l'eccezione in `CLAUDE.md` si estende solo con una decisione esplicita.
