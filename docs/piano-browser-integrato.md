# Piano di implementazione: browser dell'agente (modello Hermes)

Dec 16, 2026 · bozza da discutere. Riferimento: `docs/studio-browser-integrato.md`.

Questa versione sostituisce il piano a tre varianti (finestra separata, streaming, Tauri 3 con CEF). Il
browser segue il modello di Hermes Agent:
- **browser dell'agente con profilo proprio**;
- visto **dentro AION in streaming**, con controllo condiviso;
- **collegamento facoltativo al Chrome dell'utente**.

Niente Chromium incluso nell'app e niente finestre di altri programmi agganciate alla nostra.

## Stato (17 dic 2026)

| Fatto | Dove |
| --- | --- |
| Ricerca del browser (Chrome, poi Edge, Brave, Chromium), avvio **headless** (`--headless=new`: niente finestra né icona nella barra; finestra fuori schermo solo se l'headless non parte, per esempio per la policy "HeadlessMode") con profilo persistente, Job Object | `src-tauri/src/browser/launcher.rs`, `mod.rs` |
| Il browser si presenta come un Chrome normale: `navigator.webdriver` falso (`--disable-blink-features=AutomationControlled`; Chrome lo mette a vero appena è controllato da remoto, e Google e GitHub rifiutavano il login), user agent senza "HeadlessChrome" e con i client hint veri del browser (`Emulation.setUserAgentOverride` su ogni scheda), schermo 1920x1080. "Apri nella finestra" riavvia lo stesso profilo con una finestra visibile sulla stessa pagina, e headless al ritorno | `launcher.rs`, `mod.rs`, `tab.rs`, `commands.rs` |
| Client CDP sulla pipe (handle 3 e 4) | `cdp.rs` |
| Schermo dell'agente nel pannello Browser: fotogrammi su richiesta, mouse, tastiera, dialoghi JavaScript, popup, crash | `screen.rs`, `commands.rs`, `ui/src/dock/browser/` |
| Server MCP `browser` del plugin `aion`, servito dalla shell (HTTP su `127.0.0.1` con token per avvio): `navigate` (indirizzo o ricerca Google), `read` (testo in Markdown con i link, a pezzi), `snapshot`, `tabs`. Il modello li vede come `mcp__browser__<tool>` (in chat «Browser · Apri pagina»); la skill `browser` del plugin spiega come usarli. L'agente usa la scheda mostrata nel pannello, che si apre da sola | `mcp.rs`, `bridge.rs`, `pi/plugins/aion/` |
| Tool che agiscono sulla pagina per riferimento dello snapshot (1.5): `click`, `type`, `select`, `press`, `scroll`, `wait`. Eventi di input reali; coordinate calcolate dalla shell al momento dell'azione | `tab.rs`, `bridge.rs` |
| Regole di sicurezza nella shell (1.7): siti sensibili in sola lettura (banche, pagamenti, SPID/CIE, fisco e previdenza, sanità, password manager, console di amministrazione); conferma dell'utente (card «AION vuole agire nel browser» sopra la chat, chiesta dalla shell e valida in ogni modalità di permessi) per le azioni irreversibili o che creano/eliminano qualcosa, con codice monouso legato alla singola azione; nessuna conferma per link, ricerca, filtri, ordinamento e compilazione; mai scrittura nei campi password; registro locale delle azioni (`browser-actions.jsonl`, senza testi digitati); il codice di conferma resta nella shell | `policy.rs`, `bridge.rs`, `mcp.rs` |
| Passaggio di controllo (1.8): `handoff` (login, CAPTCHA, altro). Il pannello mostra la richiesta con "Ho finito" e "Annulla"; per login e CAPTCHA la shell controlla la pagina una volta al secondo e restituisce il controllo da sola quando non ci sono più campi password o codice, CAPTCHA né indirizzi di accesso, stabile per circa 3 secondi. L'attesa tiene aperta la chiamata MCP (timeout lungo in `.mcp.json`); il pulsante Ferma della chat la interrompe (`abort` → `cancel_all`) | `control.rs`, `mcp.rs` |
| Ciclo di vita (1.2): il browser si chiude da solo dopo 15 minuti senza uso (nessuna chiamata dell'agente, pannello chiuso, nessun handoff o "Prendo io il controllo") e alla prossima chiamata riparte sulla pagina dove era; se va in crash o l'utente lo chiude, la chiamata successiva lo riavvia | `commands.rs` (`watch_idle`) |
| Tool `screenshot` (JPEG della parte visibile, inviato al modello come immagine MCP) e `dialog` (accetta o rifiuta `alert`, `confirm`, `prompt`, "lascia la pagina"): accettare un dialogo è giudicato come un clic su un pulsante con il testo del messaggio, quindi "Eliminare il carrello?" chiede conferma all'utente | `tab.rs`, `bridge.rs`, `mcp.rs` |
| Interruttore e policy dell'IT (1.10): l'utente spegne il server `browser` per agente dall'editor dell'agente (`disabledServers`); l'IT lo spegne per tutto il computer o fissa domini bloccati, in sola lettura o consentiti con la chiave `HKLM\SOFTWARE\Policies\AION\Desktop` (Windows, Group Policy/Intune) o con il file `browser-policy.json` (tutti i sistemi, MDM). Da spento: tool e skill non offerti, pillola Browser nascosta, pannello che spiega il motivo | `managed.rs`, `policy.rs`, `bridge.rs` |
| Suite di prompt injection (1.11) su browser reale, in italiano e inglese: istruzioni nel testo e nascoste, token di conferma piantato nella pagina, pulsante con nome per screen reader innocuo ("Filtra") su "Elimina account", modulo POST dietro un'etichetta innocua, link trasparente sopra un pulsante (clickjacking), campi PIN/password/codice senza `type=password`; più i test unitari sul contenitore "dati web" che una pagina non può chiudere | `bridge.rs` (`real_prompt_injection_probe`), `tab.rs`, `policy.rs`, `mcp.rs` |
| Upload e download (2.7): la scelta file della pagina è intercettata (`Page.setInterceptFileChooserDialog`) e apre il **selettore di file del sistema** sopra AION, sia che abbia cliccato l'agente sia l'utente nel pannello; i file scelti arrivano alla pagina con `DOM.setFileInputFiles`. Solo l'utente sceglie i file: il modello non ha tool per indicare un percorso, aspetta finché il selettore è aperto e riceve solo i nomi scelti. I download vanno nella cartella **Download** dell'utente (Windows e macOS, letta da Tauri): Chrome scarica in una cartella di appoggio di AION (`allowAndName`) e la shell sposta il file finito con un nome libero ("nota (1).txt"), perché con `allow` Chrome sovrascrive un file con lo stesso nome. Il pannello mostra avanzamento e "Mostra nella cartella"; l'agente riceve dove è stato salvato il file | `files.rs`, `BrowserDownloads.tsx` |
| Controllo condiviso (2.4), in versione semplificata: niente modalità "Guida l'agente" con input bloccato. Bordo colorato attorno allo schermo per tutto il turno in cui l'agente usa il browser, riquadro con etichetta sull'elemento che sta per cliccare, scrivere o scegliere (la shell aspetta 0,35 s prima di agire), "Prendo io il controllo": i tool dell'agente rispondono "utente al comando" e l'estensione aspetta finché l'utente preme "Restituisci ad AION", poi riprende | `control.rs`, `BrowserPanel.tsx`, `control.ts` |

### Schede per chat (23 dic 2026)

Ogni chat ha il suo gruppo di schede nello stesso browser (`session.rs`), al massimo 5:

- **Isolamento.** Ogni comando CDP nomina la sua scheda, e gli id (`t1`, `t2`…) si cercano solo nel gruppo di chi
  chiama. Code, controllo dell'utente, conferme, upload e notizie sui download sono per chat: un login in attesa in
  una non ferma le altre. Verificato da `real_two_chats_probe`: due chat aprono, cambiano, cliccano, scrivono e
  chiudono schede insieme, e ogni pagina riceve solo le azioni della sua.
- **Thread e automazioni.** Un thread laterale usa le schede della sua chat, con una scheda corrente propria; un ramo è
  una chat a sé; un'automazione usa la chat della sua esecuzione.
- **Scheda mostrata e scheda dell'agente** sono distinte. Il turno parte da quella che l'utente guarda; il pannello
  segue l'agente finché l'utente non ne sceglie una. Se l'agente si ritrova su un'altra scheda (chiusa dall'utente,
  popup, controllo restituito altrove), la chiamata successiva non agisce e glielo spiega.
- **Schede in secondo piano.** `Emulation.setFocusEmulationEnabled` è attivo su ogni scheda (`Tab::attach`): senza,
  Chrome tratta come nascoste quelle non in primo piano, che smettono di disegnare e rispondono a ogni clic dopo 2 s
  (Chrome 159, `real_parallel_tabs_probe`).
- **Popup.** Si seguono anche a pannello chiuso, nel gruppo di chi li apre, fino a 10 schede.
- **Inattività.** Dopo 15 minuti le schede di una chat si chiudono; indirizzi e id restano in memoria (mai su disco) e
  ognuna si riapre quando serve.
- **In comune:** profilo, login e cookie. "Apri nella finestra" riavvia il browser per tutti, quindi è rifiutata mentre
  lavora l'agente di un'altra chat.

Memoria di Chrome su un Mac, con siti veri (somma degli RSS, che conta più volte la memoria condivisa: valori per
eccesso): circa 1 GB con 1 scheda, 1,6 GB con 5, 3,3 GB con 20 (4 chat al limite), 1,4 GB dopo la sospensione delle
schede di 3 chat su 4.

### Barra unica del pannello (23 dic 2026)

Prima c'erano tre righe uguali (schede del dock, schede del browser, indirizzo), più una quarta quando lavorava l'agente.
Ora ce n'è una sola di 50 px (`BrowserBar.tsx`), che nel tab Browser sostituisce anche la barra del dock:

- **La scheda mostrata è il campo dell'indirizzo** (`AddressField.tsx`): prima il sito, poi il resto; l'indirizzo completo
  appare quando si scrive. `https://` è nascosto, `http://` resta visibile perché la pagina non è protetta.
- **Chi guida si legge nel campo**, con "Prendo io" e "Restituisci". L'altezza non cambia: una riga che compare e scompare
  ridimensionava la pagina a ogni turno dell'agente. Solo una richiesta all'utente (`handoff`) aggiunge una riga.
- **Le altre schede** (`BrowserTabs.tsx`) sono icone accanto al campo da 640 px in su; il contatore apre sempre l'elenco
  completo, da cui si cambiano, chiudono e aprono. Gli altri pannelli del dock stanno nel menu a sinistra.
- **Bordo dello schermo** (`DriveFrame.tsx`): linea sottile e luce morbida, rossa per l'agente e ambra per l'utente.
  Quella dell'agente cresce e cala lentamente, per distinguere "lavora" da "bloccato". Luci e scintille lungo il bordo
  disturbavano: tolte, con la preferenza "Animazione mentre lavora" del plugin AION.
- **Icone dei siti:** iniziale su un colore fisso per sito. Le icone vere andrebbero lette dal browser dell'agente.
- **Fasce bianche attorno alla pagina, risolte.** Quando si chiude la scheda davanti, Chrome ridà a quella sotto la misura
  della finestra nascosta (1280x713) e manda immagini con la pagina in un angolo. Lo stream se ne accorge dalla misura
  delle immagini e reimposta quella del pannello (`SizeGuard` in `screen.rs`, `real_frame_size_probe`).

La proposta scelta, con le due scartate, è in `ui/design-proposals/browser.html`.

Fase 1 chiusa, salvo il profilo usa e getta (1.3), escluso per scelta del prodotto: si usa solo il profilo
persistente. Prossimi passi: casi che lo streaming non mostra ancora (2.7: menu `<select>` aperti dall'utente, IME, permessi
e certificati), login Google nella finestra vera (2.8), misure sui tre sistemi (2.9).

## Il modello in breve

| Modalità | Cosa fa | In Hermes | In AION |
| --- | --- | --- | --- |
| **Browser dell'agente** (default) | Edge/Chrome installato, avviato da AION con un profilo dedicato. L'utente fa il login una volta, i cookie restano | Chromium locale con `user_data_dir` | Edge su Windows (sempre presente), Chrome/Edge/Chromium/Brave su macOS e Linux |
| **Sessione usa e getta** | Profilo temporaneo, cancellato a fine chat: per ricerche senza login | Chromium per sessione (default di Hermes) | Opzione per chat o nelle automazioni |
| **Schermo dell'agente** | Il browser si vede dentro la finestra di AION, in streaming. O guida l'agente o guida l'utente | "Bot Screen" | Pannello accanto alla chat |
| **Collegati al mio Chrome** | L'agente lavora nel Chrome vero dell'utente, con tutte le sue sessioni, dopo un "Consenti" di Chrome | `/browser connect` | Opzione avanzata, disattivata di default |
| **Vault delle credenziali** | Login compilati senza che il modello veda mai la password | `browser_vault` | Valori presi dal portachiavi del sistema, scritti dalla shell nel campo |

Cosa **non** prendiamo da Hermes:

- **Python generato dal modello (`browser_exec`) e CDP grezzo come tool**: troppo potenti per un prodotto per
  utenti non tecnici, e le regole di sicurezza non riescono a controllarli. Il modello usa tool di alto
  livello (albero di accessibilità con riferimenti); il CDP grezzo resta interno alla shell.
- **Browser cloud** (Browserbase e simili): i cookie e le pagine dei clienti finirebbero su server di terzi.
  Fuori dal piano; si rivaluta solo su richiesta esplicita, con DPIA.
- **Camofox e browser anti-rilevamento**: la licenza AGPL e lo scopo (aggirare i controlli anti-bot) non sono
  compatibili con il prodotto.

Fuori dal piano anche **Tauri 3 con CEF** e l'**aggancio della finestra di Chrome** dentro AION (opzioni I2
e I4 dello studio). Si rivalutano solo se lo streaming non regge alle misure della fase 0.

## Architettura

```
pi (processo per chat)                    shell Rust (unica proprietaria del browser)          UI React
┌──────────────────────┐   MCP (HTTP     ┌──────────────────────────────────────┐  eventi   ┌────────────────┐
│ estensione aion-mcp  │   127.0.0.1)    │ browser::mcp      server MCP         │ ────────▶ │ schermo        │
│ server `browser` del │ ──────────────▶ │ browser::bridge   tool dell'agente   │ ◀──────── │ dell'agente,   │
│ plugin `aion`        │ ◀── + token ─── │ browser::policy   domini, categorie  │  comandi  │ card, stato    │
└──────────────────────┘                 │ browser::session  profili, schede    │           └────────────────┘
                                          │ browser::cdp      client CDP         │
                                          │ browser::screen   streaming e input  │
                                          │ browser::vault    credenziali        │
                                          │ browser::connect  Chrome dell'utente │
                                          └──────────────────────────────────────┘
                                                     │ CDP (pipe)          │ CDP (Consenti di Chrome)
                                                     ▼                     ▼
                                          Edge/Chrome con profilo AION   Chrome dell'utente
```

Scelte e motivi:

- **La shell possiede il browser**, come possiede pi: avvio, Job Object, chiusura per inattività. Un solo
  browser è condiviso tra le chat, con un gruppo di schede per chat.
- **pi vede solo tool, come per ogni plugin.** Il browser è il server MCP `browser` del plugin integrato
  `aion` (`pi/plugins/aion/.mcp.json`, con la skill `skills/browser/`). Lo serve la shell stessa
  (`browser/mcp.rs`) in HTTP su `127.0.0.1`, porta casuale; pi lo avvia con l'estensione `aion-mcp` come
  gli altri server dei plugin. L'URL del file è un segnaposto: quando pi chiede i server dell'agente,
  `mcp_bridge.rs` mette l'indirizzo vero e l'header `Authorization` con il token di questo avvio, che non
  finisce mai in un file. `exposure: direct` dichiara i tool al modello come tool normali.
- **Le regole di sicurezza stanno nella shell**, in Rust, e non dipendono dalla modalità di permessi della
  chat (il server è tra quelli scelti per l'agente, quindi `aion-permissions` lo lascia passare). Se
  un'azione richiede conferma:
  1. `bridge.rs` risponde `needsConfirmation` con un codice monouso;
  2. `mcp.rs` mostra la card sopra la chat (`browser://confirm`) e aspetta la risposta;
  3. solo se l'utente consente, ripete la chiamata con il codice, che il modello non vede mai.
- **Il vault è nella shell**: il modello chiede "compila il login di questo sito", la shell legge dal
  portachiavi e scrive nel campo via CDP. Il valore non passa mai da pi né dalla WebView.
- **Un endpoint locale.** Il server MCP è un'eccezione al principio "nessun endpoint locale": solo
  `127.0.0.1`, token per avvio confrontato a tempo costante, richieste con `Origin` o con un `Host` diverso
  dall'indirizzo locale rifiutate (difesa dal DNS rebinding). Registrato in `docs/architettura.md`.

### Tool per il modello

| Tool | Scopo |
| --- | --- |
Nomi dei tool del server `browser` (il modello li vede come `mcp__browser__<nome>`, la chat come «Browser · <azione>»):

| Tool | Scopo |
| --- | --- |
| `navigate` | Aprire una pagina nella scheda corrente |
| `tabs`, `tab` | Elencare le schede della chat; aprirne, cambiarne o chiuderne una |
| `snapshot` | Albero di accessibilità compatto con riferimenti (`e12`): lo strumento principale |
| `click`, `type`, `select`, `press`, `scroll` | Azioni su un riferimento |
| `read` | Testo della pagina o di una sezione, marcato come non fidato |
| `screenshot` | Solo quando l'albero non basta (grafici, canvas): immagine JPEG della parte visibile |
| `video` | Avvia, mette in pausa o descrive i video della pagina, anche senza pulsanti o dentro un iframe di un altro sito (`media.rs`). Verifica che il video avanzi davvero; i player in streaming (Vimeo) senza dati li avvia con un clic vero, perché `play()` li lascia fermi a 0:00; non salta avanti e non cambia velocità |
| `wait`, `dialog` | Attese; risposta ai dialoghi JavaScript (accettare quelli che confermano un'azione chiede l'utente) |
| `login` (previsto) | Compila il login del sito con il vault, previa conferma dell'utente |
| `handoff` | Passa il controllo all'utente (login, CAPTCHA, 2FA) e aspetta che lo restituisca |

I tool non accettano mai password, OTP o numeri di carta come argomenti.

### File previsti

| Percorso | Contenuto |
| --- | --- |
| `src-tauri/src/browser/mod.rs` | Gestore: ciclo di vita, chiusura per inattività, stato per la UI |
| `src-tauri/src/browser/launcher.rs` | Ricerca di Edge/Chrome per sistema, avvio con profilo e flag, Job Object |
| `src-tauri/src/browser/session.rs` | Gruppi di schede per chat, scheda mostrata e scheda dell'agente, popup, sospensione |
| `src-tauri/src/browser/cdp.rs` | Client CDP: trasporto pipe, correlazione per `id`, eventi |
| `src-tauri/src/browser/snapshot.rs` | Albero di accessibilità compatto e mappa dei riferimenti |
| `src-tauri/src/browser/policy.rs` | Domini, categorie bloccate, conferme, registro delle azioni |
| `src-tauri/src/browser/managed.rs` | Policy dell'IT: browser spento, domini bloccati, in sola lettura o consentiti |
| `src-tauri/src/browser/bridge.rs` | Esecuzione dei tool sulla scheda dell'agente, regole e conferme |
| `src-tauri/src/browser/mcp.rs` | Server MCP (HTTP locale con token): tool, attese dell'utente, card di conferma |
| `src-tauri/src/browser/screen.rs` | Schermo dell'agente: screencast, inoltro dell'input, controllo condiviso |
| `src-tauri/src/browser/files.rs` | Upload con il selettore di file del sistema, download nella cartella Download |
| `src-tauri/src/browser/vault.rs` | Credenziali per sito nel portachiavi, compilazione dei campi |
| `src-tauri/src/browser/connect.rs` | Collegamento al Chrome dell'utente (Chrome 144+) |
| `pi/plugins/aion/.mcp.json`, `pi/plugins/aion/skills/browser/` | Dichiarazione del server e guida per il modello |
| `ui/src/screens/browser/` | Schermo dell'agente, barra, card, impostazioni |
| `ui/test-pages/` (o simile) | Pagine locali di prova: form, `<select>`, upload, dialoghi, iframe, login finto, prompt injection |

## Fase 0: fondamenta e misure

Obiettivo: decidere i punti tecnici incerti prima di scrivere il prodotto.

| Attività | Uscita |
| --- | --- |
| **Spike di usabilità** con `@playwright/mcp --browser msedge --user-data-dir …` come server MCP di pi, su 5–10 siti reali dei primi clienti | Tasso di successo, token per passo, siti problematici |
| **Trasporto CDP su Windows.** `--remote-debugging-pipe` usa gli handle 3 e 4 ereditati, che la libreria standard di Rust non passa: serve codice Win32 (`STARTUPINFO.lpReserved2`, come in Node e Playwright). Ripiego: `--remote-debugging-port=0` su 127.0.0.1, che però altri processi locali possono raggiungere | Prototipo funzionante con la pipe |
| **Streaming**: prototipo di `Page.startScreencast` verso un `<canvas>` con `tauri::ipc::Channel`, con la finestra di Edge nascosta | Immagini al secondo, ritardo e CPU su Windows e macOS: decide se il modello regge |
| **Antivirus ed EDR**: Edge con profilo dedicato e debug attivo su un PC con Defender e un EDR aziendale | Elenco degli avvisi; bozza della guida per l'IT |
| **Policy aziendali**: comportamento con `RemoteDebuggingAllowed=false` e `DeveloperToolsAvailability=2` | Messaggio d'errore e disattivazione pulita |
| **RAM**: Edge con 1, 3 e 5 schede, a riposo e con lo streaming attivo | Valori in `docs/misure-fase0.md` |
| **Bridge pi ↔ shell**: estensione minima che chiama la shell via named pipe | Prova che `node:net` funziona nel pi compilato con Bun, su Windows e macOS |
| **Client CDP**: `chromiumoxide` (MIT/Apache) oppure un client minimo nostro su `serde_json` | Scelta, con licenze verificate da `cargo deny` |

Gate:
- tutti i punti hanno una risposta;
- lo streaming arriva ad almeno 15 immagini al secondo in locale;
- nessun antivirus blocca l'avvio, oppure c'è un piano per gestirlo.

Stima: 2 settimane, 1 persona.

## Fase 1: browser dell'agente e tool

Obiettivo: l'agente usa il browser con i login dell'utente e tutte le regole di sicurezza. Finché lo schermo
dell'agente non è pronto, l'utente vede la finestra vera di Edge/Chrome; dopo resta disponibile come "Apri
nella finestra".

| # | Attività | Dettagli |
| --- | --- | --- |
| 1.1 | Ricerca del browser | Windows: Edge, poi Chrome, Brave. macOS e Linux: Chrome, Edge, Chromium, Brave. Nessun browser → messaggio con le opzioni |
| 1.2 | Avvio e ciclo di vita | `--user-data-dir=<dati>/browser-profile`, senza `--enable-automation`; Job Object su Windows; chiusura dopo N minuti di inattività; riavvio se l'utente chiude il browser |
| 1.3 | Profili | ~~Persistente (default) e usa e getta~~: escluso, resta solo il profilo persistente (decisione del 17 dic 2026) |
| 1.4 | Client CDP | Trasporto pipe, attach alle schede, eventi, timeout |
| 1.5 | Tool di base | `navigate`, `tabs`, `snapshot`, `click`, `type`, `select`, `press`, `read`, `screenshot`, `wait`, `dialog` |
| 1.6 | Server MCP `browser` del plugin `aion` | Tool via MCP dalla shell, token per avvio, errori che il modello può capire |
| 1.7 | Regole di sicurezza | Domini consentiti, categorie bloccate (banche, pagamenti, SPID/CIE, Agenzia delle Entrate, sanità, password manager, console di amministrazione), conferma sulle azioni irreversibili, registro locale delle azioni |
| 1.8 | Passaggio di controllo | `handoff`: l'agente si ferma, l'utente agisce nel pannello; per login e CAPTCHA la shell si accorge da sola che ha finito, altrimenti l'utente preme "Ho finito" |
| 1.9 | UI minima | Stato del browser nella chat (sito, azione in corso), pulsante Ferma, card di conferma |
| 1.10 | Interruttore | Per agente dall'editor (server `browser` del plugin `aion`); per il computer via policy (chiave di registro / file per MDM), con domini bloccati, in sola lettura o consentiti |
| 1.11 | Test | Tool contro le pagine di prova; test delle regole in Rust; prima suite di prompt injection (anche in italiano) |

Gate:
- l'agente completa i compiti dello spike su Windows e macOS;
- nei test nessuna azione irreversibile parte senza conferma;
- test verdi in CI.

Stima: 4–5 settimane, 1 persona.

## Fase 2: schermo dell'agente

Obiettivo: il browser si vede e si usa dentro la finestra di AION, come la "Bot Screen" di Hermes.

| # | Attività | Dettagli |
| --- | --- | --- |
| 2.1 | Finestra nascosta ma attiva | Finestra vera fuori schermo o dietro AION, mai ridotta a icona; `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`, `--disable-background-timer-throttling`; verifica su Windows, macOS, Linux (X11 e Wayland) |
| 2.2 | Screencast | `Page.startScreencast` (JPEG), ack di ogni immagine, "vince l'ultima" per non accumulare ritardo; canale binario verso la UI, non base64 in JSON; risoluzione adattata alla dimensione del pannello |
| 2.3 | Pannello | `<canvas>` HiDPI accanto alla chat; barra con indirizzo e lucchetto (dagli eventi CDP), avanti/indietro, schede della chat, Ferma |
| 2.4 | Controllo condiviso | Bordo colorato mentre l'agente guida e riquadro sull'elemento su cui agisce; l'input dell'utente non viene mai bloccato. "Prendo io il controllo": finché l'utente non preme "Restituisci ad AION", i tool rispondono "utente al comando" e l'agente aspetta (decisione del 16/12/2026: niente modalità con input bloccato) |
| 2.5 | Mouse e rotella | `Input.dispatchMouseEvent`, conversione delle coordinate in pixel CSS |
| 2.6 | Tastiera e testo | `Input.dispatchKeyEvent` con tabella dei tasti (riferimento: Puppeteer, Apache-2.0); IME con `<textarea>` nascosta e `Input.imeSetComposition`/`insertText`; copia e incolla |
| 2.7 | Casi che lo streaming non mostra | `<select>` ridisegnati nella UI; scelta file con il dialogo di Tauri (`Page.setInterceptFileChooserDialog` + `DOM.setFileInputFiles`); dialoghi JavaScript come card nostre; download con `Browser.setDownloadBehavior`; per il resto (permessi, autenticazione di base, certificati) "Apri nella finestra" |
| 2.8 | Login Google | Su `accounts.google.com` la shell mostra la finestra vera allineata al pannello e sospende l'agente; a login finito torna allo streaming |
| 2.9 | Misure | Immagini al secondo, ritardo, CPU e RAM sui tre sistemi |

Gate:
- almeno 15 immagini al secondo e meno di 100 ms di ritardo in locale su un PC medio;
- login Google riuscito sui tre sistemi;
- i casi della 2.7 coperti dalle pagine di prova.

Stima: 4–6 settimane, 1 persona (tastiera e IME sono la parte più incerta).

## Fase 3: vault delle credenziali

Obiettivo: login ripetitivi (gestionali, portali dei fornitori) senza che il modello veda le password.

| # | Attività | Dettagli |
| --- | --- | --- |
| 3.1 | Archivio | Credenziali per dominio nel portachiavi del sistema (crate `keyring`, già usato per le chiavi dei provider); in UI si vedono solo dominio e utente |
| 3.2 | Salvataggio | Solo dall'utente, mai dal modello: nelle impostazioni o con "Salva questo login" dopo un `handoff` riuscito |
| 3.3 | `browser_login` | Il modello indica il form; la shell verifica che il dominio della scheda sia quello della credenziale, chiede conferma, scrive i campi via CDP |
| 3.4 | Protezioni | Nessun valore nei log, negli screenshot inviati al modello (campi password coperti) né nelle risposte dei tool; niente OTP: il 2FA resta un `handoff` |
| 3.5 | Test | Login finto nelle pagine di prova; una pagina di phishing con dominio simile deve essere rifiutata |

Gate: nei test nessun valore di credenziale compare nei log, nelle risposte dei tool o nel contesto del
modello.

Stima: 1–2 settimane, 1 persona.

## Fase 4: collegati al mio Chrome

Obiettivo: per utenti esperti, l'agente lavora nel Chrome (o Edge) vero dell'utente, come `/browser connect`
di Hermes.

| # | Attività | Dettagli |
| --- | --- | --- |
| 4.1 | Attivazione guidata | Istruzioni per `chrome://inspect/#remote-debugging` (Edge: `edge://inspect`), Chrome 144+ |
| 4.2 | Collegamento | La shell legge `DevToolsActivePort` dal profilo dell'utente e si collega; Chrome chiede "Consenti" a ogni connessione |
| 4.3 | Limiti | L'agente lavora solo nelle schede che apre lui, in un gruppo dedicato; i tool non leggono le altre schede, i cookie e lo storage |
| 4.4 | Avvisi | Disattivato di default; avviso chiaro che l'agente agisce con l'identità vera dell'utente; stesse regole e categorie bloccate |
| 4.5 | Schermo | Lo streaming funziona anche qui; il passaggio di controllo avviene direttamente nel Chrome dell'utente |

Gate:
- collegamento e scollegamento puliti;
- nei test l'agente non accede a schede che non ha aperto lui.

Stima: 1–2 settimane, 1 persona.

## Fase 5: sicurezza e rilascio

| Attività | Uscita |
| --- | --- |
| Controllo dell'esfiltrazione: dati letti su un sito che finiscono in form o URL di un altro | Avviso o blocco, con test |
| Suite di prompt injection come gate di rilascio in CI | Nessuna regressione tra versioni |
| Modalità con modelli locali: sola lettura o conferma su ogni azione | Regola applicata dalla shell |
| Guida per l'IT: processi, firma, regole EDR, policy | Documento |
| Modello di DPIA e clausole dei termini (termini dei siti, usi vietati) | Documenti, con revisione legale |
| Telemetria: solo contatori, mai URL o contenuti | Verifica sul codice |

## Calendario indicativo (1–2 persone)

| Settimane | Persona 1 | Persona 2 (se disponibile) |
| --- | --- | --- |
| 1–2 | Fase 0 | Fase 0 (spike di usabilità, prototipo di streaming) |
| 3–7 | Fase 1 (browser e tool) | Pagine di prova, suite di injection, fase 3 (vault) |
| 8–13 | Fase 2 (schermo dell'agente) | Fase 4 (Chrome dell'utente), fase 5 |
| 14 | Beta interna | Beta interna |

Con una persona sola: fasi 0 → 1 → 2 → 3 → 5 in sequenza (circa 15 settimane), e la fase 4 dopo la beta.

## Decisioni da prendere

| Decisione | Opzioni | Quando |
| --- | --- | --- |
| Endpoint locale per i tool | **Deciso:** server MCP HTTP nella shell su `127.0.0.1`, porta casuale e token per avvio, dichiarato dal plugin `aion` (la named pipe è stata abbandonata con il passaggio ai plugin) | Fatto |
| Trasporto CDP su Windows | **Deciso:** pipe con handle ereditati | Fatto |
| Client CDP | **Deciso:** client nostro (`cdp.rs`) | Fatto |
| Un browser per tutte le chat o uno per chat | **Deciso:** uno condiviso, con un gruppo di schede per chat. Più browser vorrebbe dire più profili (Chrome non ne apre uno due volte), quindi login da rifare in ogni chat | Fatto |
| Profilo di default | **Deciso:** solo persistente; il profilo usa e getta (1.3) è escluso | Fatto |
| Browser nelle automazioni senza finestra | Disattivato (proposta, visto che non c'è un profilo usa e getta); profilo persistente in sola lettura | Con le automazioni |
| Schermo dell'agente come vista di default | Sì, con "Apri nella finestra" (proposta); scelta dell'utente | Fine fase 2 |

## Rischi principali

| Rischio | Mitigazione |
| --- | --- |
| Streaming poco fluido o input imperfetto (IME, tasti speciali) | Prototipo e gate già in fase 0; "Apri nella finestra" sempre disponibile |
| Chrome smette di disegnare la finestra nascosta | Flag anti-throttling, verifica per sistema; in alternativa finestra dietro AION |
| Gli EDR segnalano il browser avviato con il debug remoto | Verifica in fase 0, firma del codice, guida per l'IT |
| Le policy aziendali vietano il debug remoto | Disattivazione pulita con messaggio |
| Credenziali compilate su un sito di phishing | Verifica in Rust del dominio esatto prima di `browser_login`, test dedicato |
| L'agente collegato al Chrome vero tocca dati personali | Disattivato di default, solo schede dell'agente, categorie bloccate |
| Prompt injection | Regole nella shell, conferme, categorie bloccate, suite di test come gate |
