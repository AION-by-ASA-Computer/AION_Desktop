# Piano di implementazione: browser dell'agente (modello Hermes)

Dec 16, 2026 · bozza da discutere. Riferimento: `docs/studio-browser-integrato.md`.

Questa versione sostituisce il piano a tre varianti (finestra separata, streaming, Tauri 3 con CEF). Il
browser segue il modello di Hermes Agent:
- **browser dell'agente con profilo proprio**;
- visto **dentro AION in streaming**, con controllo condiviso;
- **collegamento facoltativo al Chrome dell'utente**.

Niente Chromium incluso nell'app e niente finestre di altri programmi agganciate alla nostra.

## Stato (16 dic 2026)

| Fatto | Dove |
| --- | --- |
| Ricerca del browser (Chrome, poi Edge, Brave, Chromium), avvio fuori schermo con profilo persistente, Job Object | `src-tauri/src/browser/launcher.rs`, `mod.rs` |
| Client CDP sulla pipe (handle 3 e 4) | `cdp.rs` |
| Schermo dell'agente nel pannello Browser: fotogrammi su richiesta, mouse, tastiera, dialoghi JavaScript, popup, crash | `screen.rs`, `commands.rs`, `ui/src/dock/browser/` |
| Bridge pi ↔ shell (named pipe con token) e estensione `aion-browser`: `browser_navigate` (indirizzo o ricerca Google), `browser_read` (testo in Markdown con i link, a pezzi), `browser_snapshot`, `browser_tabs`. L'agente usa la scheda mostrata nel pannello, che si apre da sola | `bridge.rs`, `pi/extensions/aion-browser/` |
| Tool che agiscono sulla pagina per riferimento dello snapshot (1.5): `browser_click`, `browser_type`, `browser_select`, `browser_press`, `browser_scroll`, `browser_wait`. Eventi di input reali; coordinate calcolate dalla shell al momento dell'azione | `tab.rs`, `bridge.rs` |
| Regole di sicurezza nella shell (1.7): siti sensibili in sola lettura (banche, pagamenti, SPID/CIE, fisco e previdenza, sanità, password manager, console di amministrazione); conferma dell'utente (card di pi) per le azioni irreversibili o che creano/eliminano qualcosa, con codice monouso legato alla singola azione; nessuna conferma per link, ricerca, filtri, ordinamento e compilazione; mai scrittura nei campi password; registro locale delle azioni (`browser-actions.jsonl`, senza testi digitati); token del bridge nascosto ai comandi di `bash` | `policy.rs`, `bridge.rs`, `client.ts` |
| Passaggio di controllo (1.8): `browser_handoff` (login, CAPTCHA, altro). Il pannello mostra la richiesta con "Ho finito" e "Annulla"; per login e CAPTCHA la shell controlla la pagina una volta al secondo e restituisce il controllo da sola quando non ci sono più campi password o codice, CAPTCHA né indirizzi di accesso, stabile per circa 3 secondi. L'attesa avviene nell'estensione (il pulsante Ferma della chat la interrompe) | `control.rs`, `pi/extensions/aion-browser/` |
| Controllo condiviso (2.4), in versione semplificata: niente modalità "Guida l'agente" con input bloccato. Bordo colorato attorno allo schermo per tutto il turno in cui l'agente usa il browser, riquadro con etichetta sull'elemento che sta per cliccare, scrivere o scegliere (la shell aspetta 0,35 s prima di agire), "Prendo io il controllo": i tool dell'agente rispondono "utente al comando" e l'estensione aspetta finché l'utente preme "Restituisci ad AION", poi riprende | `control.rs`, `BrowserPanel.tsx`, `control.ts` |

Prossimi passi: chiusura per inattività e profilo usa e getta (1.2, 1.3), interruttore e domini configurabili dall'IT
(1.10), screenshot con i riferimenti per i modelli con visione, login Google nella finestra vera (2.8).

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
┌──────────────────────┐   named pipe    ┌──────────────────────────────────────┐  eventi   ┌────────────────┐
│ estensione           │ ──────────────▶ │ browser::bridge   tool dell'agente   │ ────────▶ │ schermo        │
│ aion-browser         │ ◀────────────── │ browser::policy   domini, categorie  │ ◀──────── │ dell'agente,   │
│ (tool per il modello)│   + token       │ browser::session  profili, schede    │  comandi  │ card, stato    │
└──────────────────────┘                 │ browser::cdp      client CDP         │           └────────────────┘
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
- **pi vede solo tool.** L'estensione `aion-browser` registra i tool (`pi.registerTool`) e li inoltra alla
  shell con `node:net`, su una **named pipe** (Windows) o un socket Unix (macOS, Linux). Percorso e token
  casuale arrivano a pi come variabili d'ambiente (`AION_BROWSER_IPC`, `AION_BROWSER_TOKEN`).
- **Le regole di sicurezza stanno nella shell**, in Rust, così l'estensione non le può aggirare. Se
  un'azione richiede conferma:
  1. la shell risponde `needs_confirmation`;
  2. l'estensione mostra la card con `ctx.ui.confirm`;
  3. l'estensione ripete la chiamata con il token di conferma.
- **Il vault è nella shell**: il modello chiede "compila il login di questo sito", la shell legge dal
  portachiavi e scrive nel campo via CDP. Il valore non passa mai da pi né dalla WebView.
- **Nessuna porta TCP nostra.** La pipe del bridge è un'eccezione nuova al principio "nessun endpoint
  locale": va registrata in `docs/architettura.md` (Decisioni aperte) prima di fondere il codice.

### Tool per il modello

| Tool | Scopo |
| --- | --- |
| `browser_navigate`, `browser_tabs` | Aprire pagine, gestire le schede della chat |
| `browser_snapshot` | Albero di accessibilità compatto con riferimenti (`e12`): lo strumento principale |
| `browser_click`, `browser_type`, `browser_select`, `browser_press` | Azioni su un riferimento |
| `browser_read` | Testo della pagina o di una sezione, marcato come non fidato |
| `browser_screenshot` | Solo quando l'albero non basta (grafici, canvas) |
| `browser_wait`, `browser_dialog` | Attese e dialoghi JavaScript |
| `browser_login` | Compila il login del sito con il vault, previa conferma dell'utente |
| `browser_handoff` | Passa il controllo all'utente (login, CAPTCHA, 2FA) e aspetta che lo restituisca |

I tool non accettano mai password, OTP o numeri di carta come argomenti.

### File previsti

| Percorso | Contenuto |
| --- | --- |
| `src-tauri/src/browser/mod.rs` | Gestore: ciclo di vita, chiusura per inattività, stato per la UI |
| `src-tauri/src/browser/launcher.rs` | Ricerca di Edge/Chrome per sistema, avvio con profilo e flag, Job Object |
| `src-tauri/src/browser/session.rs` | Profilo persistente e profili usa e getta, gruppi di schede per chat |
| `src-tauri/src/browser/cdp.rs` | Client CDP: trasporto pipe, correlazione per `id`, eventi |
| `src-tauri/src/browser/snapshot.rs` | Albero di accessibilità compatto e mappa dei riferimenti |
| `src-tauri/src/browser/policy.rs` | Domini, categorie bloccate, conferme, registro delle azioni |
| `src-tauri/src/browser/bridge.rs` | Server della named pipe per l'estensione, con token |
| `src-tauri/src/browser/screen.rs` | Schermo dell'agente: screencast, inoltro dell'input, controllo condiviso |
| `src-tauri/src/browser/vault.rs` | Credenziali per sito nel portachiavi, compilazione dei campi |
| `src-tauri/src/browser/connect.rs` | Collegamento al Chrome dell'utente (Chrome 144+) |
| `pi/extensions/aion-browser/` | Tool per il modello e client della pipe |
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
| 1.3 | Profili | Persistente (default) e usa e getta (cartella temporanea cancellata a fine chat); "cancella dati di navigazione" nelle impostazioni |
| 1.4 | Client CDP | Trasporto pipe, attach alle schede, eventi, timeout |
| 1.5 | Tool di base | `navigate`, `tabs`, `snapshot`, `click`, `type`, `select`, `press`, `read`, `screenshot`, `wait`, `dialog` |
| 1.6 | Estensione `aion-browser` e bridge | Registrazione dei tool, pipe con token, errori che il modello può capire |
| 1.7 | Regole di sicurezza | Domini consentiti, categorie bloccate (banche, pagamenti, SPID/CIE, Agenzia delle Entrate, sanità, password manager, console di amministrazione), conferma sulle azioni irreversibili, registro locale delle azioni |
| 1.8 | Passaggio di controllo | `browser_handoff`: l'agente si ferma, l'utente agisce nel pannello; per login e CAPTCHA la shell si accorge da sola che ha finito, altrimenti l'utente preme "Ho finito" |
| 1.9 | UI minima | Stato del browser nella chat (sito, azione in corso), pulsante Ferma, card di conferma |
| 1.10 | Interruttore | Funzione disattivabile nelle impostazioni e via policy (chiave di registro / MDM) |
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
| 3.2 | Salvataggio | Solo dall'utente, mai dal modello: nelle impostazioni o con "Salva questo login" dopo un `browser_handoff` riuscito |
| 3.3 | `browser_login` | Il modello indica il form; la shell verifica che il dominio della scheda sia quello della credenziale, chiede conferma, scrive i campi via CDP |
| 3.4 | Protezioni | Nessun valore nei log, negli screenshot inviati al modello (campi password coperti) né nelle risposte dei tool; niente OTP: il 2FA resta un `browser_handoff` |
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
| Endpoint locale per il bridge | Named pipe con token (proposta); MCP stdio sidecar | Fine fase 0 |
| Trasporto CDP su Windows | Pipe con handle ereditati (proposta); porta 0 su 127.0.0.1 | Fine fase 0 |
| Client CDP | `chromiumoxide`; client nostro | Fine fase 0 |
| Un browser per tutte le chat o uno per chat | Uno condiviso con gruppi di schede (proposta); uno per chat | Inizio fase 1 |
| Profilo di default | Persistente (proposta, come Hermes con `user_data_dir`); usa e getta | Inizio fase 1 |
| Browser nelle automazioni senza finestra | Profilo usa e getta in sola lettura (proposta); disattivato | Inizio fase 1 |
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
