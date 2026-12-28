# Modelli locali: hardware, catalogo, raccomandazioni, download, motore

Implementa la parte "Modelli locali" di `architettura.md` (comandi Tauri `models_*`). Codice in
`src-tauri/src/models/`, UI in `ui/src/screens/models/`.

## Pezzi

| File | Ruolo |
| --- | --- |
| `hardware.rs` | RAM, CPU, GPU/VRAM (NVIDIA via `nvidia-smi`, Apple Silicon, AMD su Linux), disco libero, idoneità al fine-tuning, build di llama-server consigliata |
| `bandwidth.json` | Banda di memoria pubblicata dai produttori, per stimare i token/s |
| `catalog.json` | Catalogo incorporato, **generato** da `build/catalog/gen_catalog.py` (dimensioni, SHA-256, revisione fissata da Hugging Face) a partire da `build/catalog/seed.json` |
| `recommend.rs` | Per ogni modello sceglie la quantizzazione, il contesto servibile e stima la velocità |
| `download.rs` | Download da Hugging Face con ripresa (`Range`), verifica SHA-256, proxy e mirror (`HF_ENDPOINT`); un modello può essere più file (cartella MLX) |
| `engines.rs` | I tre motori (llama.cpp, Strata, oMLX), come si trovano sul computer e la regola che sceglie il motore di ogni modello |
| `llama_archs.json` | Architetture che il llama.cpp fissato in `engine.json` sa caricare, **generato** da `build/catalog/gen_llama_archs.py` |

## Regole di raccomandazione

Per ogni modello, tra le quantizzazioni (dalla più piccola alla più grande) che stanno in memoria e su disco:

1. la più grande stimata ≥ 10 token/s;
2. altrimenti la più grande entro il 90% della più veloce;
3. se non si può stimare nessuna velocità: la più piccola.

Ordine: prima i modelli "adatti" (≥ 10 token/s), poi i "lenti", poi i "non adatti"; dentro ogni gruppo per `editorial_rank`.
Il contesto servito è quello del modello (max 128K), dimezzato finché la KV cache sta in memoria, minimo 16K.

La velocità è una **stima** (decodifica limitata dalla banda di memoria, efficienza 65% su GPU e 55% su CPU): va sostituita da un benchmark misurato.

## Più motori e scelta automatica

Un modello non sceglie il motore: lo sceglie il formato dei suoi file, e l'app passa al motore giusto
quando il modello viene avviato (si ferma quello in esecuzione, ne gira uno solo alla volta).

| Motore | Formato | Dove gira | Come si ottiene |
| --- | --- | --- | --- |
| llama.cpp | GGUF | macOS, Windows, Linux | lo installa AION (scheda Motori), con hash verificato |
| Strata | pack `.strata` | macOS Apple Silicon (15+), Windows x64, Linux x86_64 | app separata, la installa l'utente (comando mostrato nella scheda Motori) |
| oMLX | MLX (cartella di safetensors) | solo macOS Apple Silicon | app separata, la installa l'utente |

Regola (`engines::route`, in ordine): file `.strata`, tag `strata` o proprietario `strata-engine` → Strata;
tag o libreria `mlx` → oMLX; architettura GGUF che comincia per `strata` → Strata; altrimenti llama.cpp.
Per un GGUF si controlla anche che l'architettura sia nell'elenco di `llama_archs.json`: se manca il modello
è mostrato come "non supportato" e non si può scaricare né avviare (e un file locale con quell'architettura
è rifiutato all'importazione), invece di fallire a metà caricamento. Aggiornando `engine.json` va rigenerato
l'elenco (`python3 -I build/catalog/gen_llama_archs.py`); un test lo verifica.

- **Strata**: AION non scarica mai i file `.strata` (il formato è ancora in evoluzione): usa solo
  `strata launch --family <famiglia> --model <build> --context N --access local --port P --api-key K --yes --no-tui --restart`.
  Il lanciatore scarica motore e modello con hash fissati, avvia il server **in background** ed esce: per questo
  la prontezza si legge da `/health` (non dal processo) e si ferma con `strata launch --stop`. Il primo avvio
  può scaricare decine di GB (limite 3 h). Il drafting MTP / DFlash2 resta su `auto` (è l'impostazione di Strata).
  Solo le famiglie con una ricetta nota si possono avviare (oggi `Qwen4-35B-A3B-Strata`); le altre si vedono ma
  vanno usate da Strata. Il controllo risorse di AION non blocca mai Strata: decide lui come ripartire i pesi.
- **oMLX**: `omlx serve --model-dir <modelli>/mlx --host 127.0.0.1 --port P --api-key K --headless`; il server
  scopre da solo le cartelle dei modelli e si legge da `/v1/models`. I file MLX si scaricano come cartella
  (ogni file con la dimensione, e lo SHA-256 quando Hugging Face lo fornisce).
- **Collegamento a pi**: tutti i motori (llama.cpp compreso) passano da un unico provider personalizzato `aion-local` (OpenAI-compatibile, `/v1`) con la chiave in `AION_LOCAL_API_KEY`; il provider integrato llama.cpp di pi punta al router multi-modello e non funziona con il `llama-server -m` di AION.
  Il provider sta in `models.json` con `apiKey` = `${AION_LOCAL_API_KEY}` (interpolazione di pi: la chiave passa
  solo per ambiente, mai su disco; senza `${}` pi la userebbe come testo letterale). Il file si aggiorna prima
  del riavvio di pi e si ripulisce all'avvio e alla chiusura dell'app.
- **Non verificato**: Strata e oMLX non sono installati nell'ambiente di sviluppo, quindi il contratto reale
  (flag, JSON, `/health`, `--stop`) è provato solo contro script finti scritti dalla loro documentazione, e non
  è provato che pi risolva il nome della variabile in `apiKey`. Va fatto un giro con i motori veri.

### oMLX: stato in una cartella di AION

oMLX salva nel proprio `settings.json` ogni flag ricevuto, **chiave API compresa**, e per default lo fa in `~/.omlx`:
una prova ha mostrato la porta casuale e la cartella modelli di AION scritte nella configurazione dell'utente, con la
chiave di quell'esecuzione in chiaro. Per questo AION avvia oMLX con `--base-path <dati app>/runtime/omlx-data`
(impostazioni, cache e log restano lì), cancella `settings.json` prima di ogni avvio (nessuna impostazione o chiave
vecchia) e di nuovo all'arresto del motore, così la chiave non sopravvive all'esecuzione. L'installazione oMLX
dell'utente e il suo `~/.omlx` non vengono più toccati.

## Impostazioni avanzate di avvio

Il pulsante "Impostazioni avanzate" di ogni riga di *Pronti* apre una finestra dove si sceglie modello,
versione e contesto, e le opzioni del suo motore (`options.rs`, ricordate per modello nel WebView):

| Motore | Opzioni |
| --- | --- |
| llama.cpp | richieste in parallelo, cache KV (f16 / q8 / q4), flash attention, thread, layer su GPU, **decodifica speculativa** (`--spec-type`: modello drafter, MTP del modello, drafter DFlash2, n-gram) con modello drafter scelto tra i GGUF scaricati e token per passo |
| Strata | richieste in parallelo, cache KV, drafter (`--drafting auto/mtp/dflash2/off`), livello MTP, impegno di ragionamento |
| oMLX | nessuna (gestisce da sé batching e memoria) |

La WebView manda solo nomi da elenchi chiusi e numeri in intervalli fissi (campi sconosciuti rifiutati); il drafter
è un id di catalogo risolto dalla shell in un file della cartella modelli, mai un percorso. Un'opzione che non
vale per il motore del modello è rifiutata con `invalid_options`, non ignorata. I nomi dei flag sono quelli dei
`--help` dei motori installati (llama.cpp b13304, Strata 0.2.31).

Per Strata la finestra chiede a Strata stesso (`strata launch --plan`) cosa farebbe: dimensione del download,
avvisi, drafter che userà. Così un primo avvio da decine di GB non è mai una sorpresa, e l'avvio di un modello
Strata passa sempre da questa finestra.

## Usare il modello da un'altra app (API locale)

I motori partono su una porta e con una chiave casuali a ogni avvio: puntarci un'altra app vorrebbe dire
riconfigurarla a ogni cambio di modello. Per questo la shell espone un **gateway locale** (`src-tauri/src/models/gateway.rs`)
con un indirizzo fisso, mostrato nella scheda **API** della sezione Modelli delle impostazioni.

- **URL fisso**: `http://127.0.0.1:11500/v1` (porta modificabile dalla scheda; se è occupata all'avvio si usa la
  successiva e la scheda lo segnala). Il gateway ascolta solo su 127.0.0.1 e inoltra al motore in esecuzione in quel
  momento, sostituendo la chiave dell'app con quella interna del motore, che non esce mai dalla shell.
- **Nome modello fisso**: `aion-local`. Il campo `model` di ogni richiesta viene sostituito col nome del modello
  davvero caricato, quindi un'app configurata una volta funziona con qualunque modello, anche se ha un nome
  scritto a mano (`gpt-4o`). `GET /v1/models` elenca l'alias e il nome reale (lista vuota se nessun modello gira).
- **Più chiavi, una per app**: dalla scheda si creano chiavi con un nome (`sk-aion-…`), si rivedono, si copiano e si
  eliminano; eliminarne una la revoca subito senza toccare le altre. Le chiavi stanno nel **portachiavi del sistema**
  (un solo elemento JSON), mai in file né in `auth.json`; l'elenco inviato alla UI non contiene segreti e il valore di
  una chiave arriva al WebView solo quando l'utente preme Mostra/Copia o l'ha appena creata. Il portachiavi si legge
  alla prima richiesta o all'apertura della scheda, non all'avvio dell'app.
- **Cosa passa**: `/v1/*` più `/props` (solo GET), `/tokenize`, `/detokenize`; tutto il resto è 404. Senza chiave valida 401
  (tranne `GET /health`, che dice solo che il gateway è su); senza modello in esecuzione 503 `model_not_running`.
  Non aggiunge intestazioni CORS: una pagina web non può leggere le risposte.
- **Streaming**: i byte della risposta sono inoltrati man mano (token in streaming senza ritardi); una richiesta
  per connessione, così non c'è smuggling tra client.

Verificato con un llama-server reale e il modello scaricato: 401 senza chiave, risposta con chiave e alias, la chiave
dell'app non arriva mai al motore, e Hermes (`hermes chat`) risponde passando dal gateway. Vincoli di Hermes, dal suo codice:
- richiede almeno **64K di contesto** (sceglilo nella colonna Contesto; la scheda avvisa se è più basso);
- legge la finestra di contesto dal server con la chiave **della sua configurazione**: con `--api-key` da riga di
  comando la sonda non è autenticata, ricade su 4096 e rifiuta il modello. Per questo il comando scrive una
  `config.yaml` in `~/.aion/hermes` (permessi solo utente, `umask 077`) e usa quella cartella come `HERMES_HOME`,
  lasciando intatta la configurazione dell'utente. Poiché URL e chiave non cambiano più, la cartella si riusa e
  Hermes non reinstalla le dipendenze a ogni prova.

## Modelli salvati con il motore sbagliato

Un modello aggiunto da una versione precedente non ha il campo `engine` e risulta llama.cpp. All'avvio la shell
ricalcola il motore dal nome del repository (`custom::effective_engine`): se non coincide, ricostruisce il
modello dal repository (build Strata, file MLX), sostituisce la voce con lo stesso id, elimina i file scaricati
che non servono più al nuovo motore e avvia il modello sul motore giusto (con la prima build). I file importati
da disco restano sempre su llama.cpp. Serve la rete per leggere il repository; offline il modello non parte e
l'errore lo spiega.

## Le liste

*Pronti*, *Consigliati* e *Tutto Hugging Face* usano la stessa riga (`ModelRow.tsx`): nome, dati, giudizio a parole,
azioni a destra; le versioni di un modello si aprono sotto. Accanto al menù delle impostazioni non c'è spazio per
una tabella a molte colonne, quindi l'ordine si sceglie da un menu (`listSort.ts`; i valori mancanti vanno sempre
in fondo). Si filtra per testo, motore, capacità e "avviabili ora" / "adatti al mio PC". Su Hugging Face l'ordine
è quello restituito dall'Hub.

In cima a *Pronti* il riquadro `Stage.tsx` mostra il modello in esecuzione e la memoria. Quando si punta un modello
dell'elenco, la barra della memoria mostra a righe lo spazio che occuperebbe, al posto di quello in esecuzione.

## Motore: avvio di llama-server

`src-tauri/src/models/runtime.rs`. Un solo modello alla volta; avviarne un altro sostituisce il precedente.

- **Dove si cerca il binario**: variabile `AION_LLAMA_SERVER`, poi il motore installato dall'app (`<dati app>/runtime/installed.json`), poi `<dati app>/runtime/llama-server`, poi `/opt/homebrew/bin`, `/usr/local/bin`, `/usr/bin`, poi il `PATH`.
- **Come parte**: `-m <file> --host 127.0.0.1 --port <libera> --api-key <casuale> -c <contesto> [-ngl <layer>] --alias <id> --jinja --no-webui`. Solo loopback, chiave casuale generata a ogni avvio e tenuta solo in memoria.
- **Stato**: `starting` finché `/health` risponde 503, `ready` a 200 (limite di 300 s per il caricamento), `failed` se il processo muore (la UI mostra le ultime righe di output). Gli eventi arrivano su `models://runtime`.
- **Strati su GPU**: `-ngl` non si passa (salvo CPU pura, `0`, o scelta dell'utente in Avanzate): è llama.cpp a adattare il
  modello alla memoria libera (`--fit`, attivo di default). Passare "tutti i layer" lo disattiva: se la stima della cache KV
  è troppo bassa il backend Metal/CUDA va in out-of-memory. Succede davvero: il GGUF di Nanbeige 4.3 3B dichiara 22 blocchi
  ma llama.cpp carica 44 layer, quindi a 128K la cache KV pesa 22 GiB invece dei ~11 stimati, più dei 18 GiB che Metal
  concede su un Mac da 24 GiB. Senza `-ngl` lo stesso avvio non si blocca (la parte che non entra va in RAM).
- **Collegamento a pi**: finché il motore è `ready`, la shell scrive il provider `aion-local` in `models.json` e avvia pi con `AION_LOCAL_API_KEY`. Se pi è inattivo viene riavviato quando il motore diventa pronto o si ferma; la chiave non viene mai scritta su disco né vista dal WebView.
- **Benchmark**: un completamento breve (96 token) misura token/s in generazione e in lettura del prompt, da confrontare con la stima.
- **Chiusura**: il motore viene fermato all'uscita dall'app.

## Installazione del motore per sistema e GPU

`installer.rs`, scheda **Motori**. L'app non include ancora il motore: scarica la release ufficiale di llama.cpp fissata in `engine.json` (come per pi, si cambia solo di proposito; `AION_LLAMA_TAG` per provare un'altra).

- **Scelta della build** (`select`, testata sui nomi reali degli asset): macOS → `macos-arm64`; Linux e Windows → CUDA se c'è un driver NVIDIA che supporta quella versione di CUDA (si prende la più recente compatibile, con l'archivio delle librerie CUDA accanto), altrimenti Vulkan (NVIDIA, AMD e Intel), altrimenti CPU. Se la release non ha una build per quel sistema (es. Mac Intel) la UI lo dice.
- **Sicurezza**: l'SHA-256 pubblicato da GitHub per ogni file deve coincidere; un file senza checksum è rifiutato. L'estrazione non può uscire dalla cartella di destinazione (percorsi e link relativi controllati) e non esegue nulla. Alla fine si lancia `llama-server --version`: se la build non parte su questo computer l'installazione fallisce e non resta nulla.
- **Cartella**: `<dati app>/runtime/engines/<tag>-<variante>/`; le build vecchie vengono rimosse. Un'installazione alla volta; il motore in esecuzione viene fermato prima di sostituirlo.
- **Non coperto**: ROCm e SYCL (Vulkan copre le GPU AMD e Intel), Linux su architetture diverse da x64/arm64.

## Altri motori: Ollama e LM Studio

`external.rs`. Se girano sulle porte note (11434 e 1234) l'app ne elenca i modelli e, su richiesta ("Usa in AION"), li espone a pi come provider compatibile OpenAI scrivendo `models.json` nella cartella di pi gestita dall'app (solo le voci `aion-ollama` / `aion-lmstudio`; il resto del file resta com'è). Niente viene copiato né avviato: le due app restano responsabili dei loro modelli e processi. Le richieste vanno solo a loopback e ignorano il proxy di sistema; la chiave scritta (`local`) è un segnaposto che i due server ignorano.

## Esplorare tutto Hugging Face

`discover.rs`, scheda **Scopri → Tutto Hugging Face**. Elenco dei repository GGUF di tipo text-generation ordinabile per tendenza, download, apprezzamenti o aggiornamento, con ricerca per nome e filtro "solo quelli che girano sul mio computer" (la shell scorre le pagine finché ne trova abbastanza, fino a 6 pagine per richiesta).

- **Adattamento stimato**: dai metadati GGUF dell'elenco (parametri, architettura, contesto) si ricavano le dimensioni delle quantizzazioni standard (bit per peso × parametri), si stima la cache KV dalla taglia e si usa lo stesso raccomandatore del catalogo. I modelli MoE hanno i parametri attivi dal nome (`A3B`). La UI marca queste cifre come stime.
- **Valutazione esatta**: aprendo un modello (`models_hf_assess`) si leggono dimensioni reali dei file e intestazione GGUF e si ricalcola tutto; da lì si scarica una versione (la shell registra il modello e avvia il download verificato).
- **Sicurezza**: il cursore di paginazione che torna dal WebView è accettato solo se è un URL di elenco di Hugging Face; altrimenti sarebbe un modo per far chiamare alla shell indirizzi arbitrari.
- **Limiti**: i repository ad accesso ristretto sono mostrati ma non scaricabili (serve un account); i modelli in più file non sono supportati.

## Controllo delle risorse

`resources.rs`. A differenza della raccomandazione (che usa i totali della macchina), il controllo di avvio usa la memoria **libera adesso**: pesi + cache KV al contesto scelto + 0,6 GiB, contro il 90% (verde) o il 100% (giallo) di ciò che è libero; oltre, rosso. Se il modello è già in memoria nel motore, quella parte conta come recuperabile. Se non entra, propone il contesto più grande che entra.

Il campionamento live (RAM, VRAM, memoria del motore) è attivo **solo mentre la sezione Modelli è aperta** (`models_resources_watch`, ogni 2 s, evento `models://resources`): è l'unica eccezione a "niente polling" ed è dichiarata nel codice.

## Modelli personalizzati

`custom.rs`, `gguf.rs`. Salvati in `<cartella modelli>/custom.json`.

- **Da Hugging Face**: ricerca (o `proprietario/nome`), elenco dei file alla revisione fissata con SHA-256 LFS (`.gguf`; per MLX tutti i file del checkpoint; per Strata le build, con l'ultima versione di ciascuna); la struttura del modello (layer, teste KV) si legge dall'intestazione GGUF scaricando solo i primi 16 MiB. I repository ad accesso ristretto sono segnalati, non aggirati.
- **Da disco**: si sceglie un `.gguf`; resta dov'è (mai copiato né cancellato) e la struttura si legge dal file.
- Se l'intestazione non basta, si usano valori prudenti e la UI avvisa che le cifre di memoria sono approssimative.

## Limiti noti

- `editorial_rank` è un ordinamento editoriale, **non** un benchmark: va sostituito con le valutazioni AION.
- `tool_tested` è `false` per tutti i modelli finché non passano il test di tool calling di AION.
- Su Windows si rilevano solo le GPU NVIDIA: AMD e Intel sono trattate come solo CPU (con avviso nella UI).
- Il motore non è ancora incluso nell'app: si installa dalla scheda Motori (release ufficiale llama.cpp). Il motore AION con le build per piattaforma arriverà con i modelli ottimizzati.
- Strata: il modello non ha file propri in AION (li gestisce Strata), quindi "installato" è sempre vero e eliminarlo non toglie nulla dal disco.
- Non ancora: cartella modelli configurabile, catalogo firmato, modelli suddivisi in più file, token Hugging Face per i repository ad accesso ristretto, rilevamento GPU AMD/Intel su Windows (oggi solo NVIDIA).
- Provato solo su macOS (Apple Silicon). Windows e Linux compilano per costruzione ma non sono stati eseguiti.

## Aggiornare il catalogo

```bash
python3 -I build/catalog/gen_catalog.py
```

Poi rivedere il diff di `catalog.json`: le revisioni Hugging Face sono fissate a un commit.
