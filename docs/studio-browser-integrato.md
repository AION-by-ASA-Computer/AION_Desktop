# Studio: browser integrato per l'agente di AION Desktop

Dec 15, 2026 · documento di studio, nessuna decisione presa

## Obiettivo

Far usare all'agente un browser con **i login dell'utente**, per lavorare su siti che non hanno API pubbliche
(gestionali, portali di fornitori, CRM web, intranet), come fanno Claude (Claude in Chrome e il browser
integrato di Claude Desktop) e Hermes Agent.

Lo studio confronta tutte le strade note a dicembre 2026 rispetto ai vincoli di AION Desktop
(`docs/architettura.md`):

- shell Tauri 2 con il motore web del sistema, **nessun Chromium incluso**;
- leggerezza: meno di 250 MB con la finestra aperta;
- pi non si modifica: tutto passa da estensioni e server MCP;
- segreti solo nel portachiavi;
- licenze compatibili con un prodotto chiuso (niente AGPL);
- nessun server HTTP locale e nessuna porta aperta, salvo il login.

## Sintesi

1. **Non esiste una soluzione unica.** Il mercato si è assestato su due modelli, spesso offerti insieme:
   - **browser dell'agente**: un profilo separato, dove l'utente fa il login una volta e i cookie restano
     (Claude Code Desktop, Claude Cowork, il browser integrato di ChatGPT, Hermes con `user_data_dir`);
   - **estensione nel browser vero dell'utente**: l'agente lavora nelle schede di Chrome o Edge con tutte le
     sessioni già aperte (Claude in Chrome, Playwright Extension, l'estensione Chrome di OpenAI).
2. **Proposta per AION Desktop:**
   - **Fase A, da fare subito:** "Browser di AION". L'app avvia **Edge o Chrome già installati** con un
     profilo dedicato in `%APPDATA%\AION\browser-profile` e li guida con il protocollo CDP su pipe, senza
     porte aperte. Su Windows Edge c'è sempre: zero MB in più nell'installer.
   - **Fase B, dopo la validazione:** **estensione AION** per Chrome ed Edge, collegata alla shell con il
     native messaging. Serve per chi vuole usare le sessioni del suo browser di tutti i giorni.
3. **Da scartare:**
   - la WebView2 di Tauri come browser dell'agente: solo Windows, e Google blocca il login nei browser
     incorporati;
   - l'importazione dei cookie da Chrome o Edge su Windows: si fa solo con tecniche da malware;
   - i browser cloud con i login dell'utente: cookie presso terzi, GDPR, rischio legale;
   - Lightpanda (AGPL) e Camoufox (anti-rilevamento, pesante).
4. **Browser dentro la finestra di AION** (requisito aggiunto il 15 dicembre): la proposta è un pannello che
   mostra in streaming l'Edge/Chrome installato, con la finestra vera solo per il login Google e pochi casi
   speciali. Tauri 3 con runtime CEF è l'alternativa da seguire, ma oggi è alpha, senza sandbox su Windows e
   senza login Google garantito (sezione "Browser integrato nella finestra").
5. **Il rischio principale non è tecnico ma di sicurezza:** la prompt injection non è risolta da nessuno.
   L'agente agisce con l'identità dell'utente, quindi servono permessi per sito, conferme sulle azioni
   irreversibili e categorie di siti bloccate per default (sezione Sicurezza).

## Le strade possibili

### Panoramica

| # | Strada | Come funziona | Login dell'utente | Piattaforme | Licenza | Valutazione |
| --- | --- | --- | --- | --- | --- | --- |
| A | **Browser installato con profilo dedicato, via CDP** | La shell avvia Edge/Chrome con `--user-data-dir` proprio e `--remote-debugging-pipe` | Sì, dopo un login fatto una volta nel profilo di AION, che resta | Windows (Edge sempre presente); macOS/Linux se c'è un browser Chromium | Nostro codice; Playwright Apache-2.0, chromiumoxide MIT/Apache | **Consigliata come base** |
| B | **Estensione AION + native messaging** | Estensione MV3 che usa `chrome.debugger` sulle schede di un gruppo, collegata alla shell | Sì, tutte le sessioni del browser vero | Chrome ed Edge su tutti i sistemi | Nostro codice; riferimenti Apache/MIT | **Consigliata come seconda fase** |
| C | **Collegamento al Chrome dell'utente (Chrome 144+)** | L'utente attiva `chrome://inspect/#remote-debugging`; Chrome chiede "Consenti" a ogni connessione | Sì, tutto il profilo | Chrome 144+ ed Edge | chrome-devtools-mcp BSD-3 | Solo opzione avanzata |
| D | WebView2 di Tauri come browser dell'agente | Seconda finestra Tauri; CDP con `CallDevToolsProtocolMethod`, senza porta | Dopo un login nella WebView | **Solo Windows** (WKWebView non ha CDP né WebDriver) | MIT/Apache | Scartata |
| E | Chrome for Testing incluso o scaricato | Come A, ma con un Chromium nostro (~150 MB) | Dopo un login | Tutte | BSD | Solo come riserva su macOS/Linux senza Chrome |
| E2 | **Chromium incorporato nella finestra (CEF)** | Chromium dentro l'app, CDP in-process con `SendDevToolsMessage` | Dopo un login, ma Google blocca il login nei CEF | Tutte | BSD | Possibile, ma rivede la decisione 3 (sezione dedicata) |
| F | Copia o importazione dei cookie | Si decifra il profilo dell'utente e lo si copia in quello gestito | Sì, copiati | Firefox ovunque; Chrome/Edge solo su macOS | — | **Scartata su Windows** |
| G | Browser cloud (Browserbase, Steel, Hyperbrowser, Anchor) | Chromium remoto con profili sul server del fornitore | Sì, ma i cookie stanno da terzi | Tutte | SaaS | Scartata per i login |
| H | Camoufox / Lightpanda | Firefox modificato anti-fingerprint / motore headless in Zig | No | Limitate | MPL / **AGPL** | Scartate |

### A. Browser installato con profilo dedicato (consigliata)

È lo stesso modello del browser integrato di Claude Code Desktop, di Claude Cowork e di ChatGPT: un profilo
pulito, separato da quello personale, dove l'utente fa il login quando serve (anche Google OAuth) e i cookie
restano.

**Come si fa:**

- La shell trova il browser: Edge su Windows (sempre installato), poi Chrome, Brave, Chromium.
- Lo avvia con `--user-data-dir=%APPDATA%\AION\browser-profile` e `--remote-debugging-pipe`. La pipe evita
  la porta TCP: nessun altro processo locale può collegarsi. Il processo entra nel Job Object, come pi.
- Dal Chrome 136 (marzo 2025) il debug remoto è ignorato **solo sul profilo predefinito**; con un profilo
  dedicato funziona senza nessuna conferma.
- La finestra del browser è **visibile**: l'utente vede cosa fa l'agente, fa il login, risolve i CAPTCHA e
  può riprendere il controllo in ogni momento.

**Punti di forza:**

- Zero MB nell'installer su Windows; nessun Chromium da aggiornare.
- Browser vero, con impronta reale: molti meno blocchi anti-bot di un Chromium headless.
- Il login Google funziona, perché non è un browser incorporato.
- L'agente non vede mai il profilo personale dell'utente: danni limitati in caso di prompt injection.
- Nessuna estensione da pubblicare e nessuna revisione degli store.

**Punti deboli:**

- L'utente deve rifare il login nei siti che userà (una volta, poi restano).
- **Antivirus ed EDR**: avviare un browser con `--remote-debugging-*` corrisponde a regole di rilevamento
  diffuse (Sigma "Browser Started with Remote Debugging", Elastic "Potential Cookies Theft via Browser
  Debugging"), perché gli infostealer usano lo stesso trucco. Serve firma del codice, una guida per l'IT con
  processo, firmatario e catena padre-figlio, e la verifica su Defender e sugli EDR più diffusi.
- La policy aziendale `RemoteDebuggingAllowed=false` blocca questa strada sui PC gestiti.
- RAM: un'istanza di Edge costa qualche centinaio di MB, **fuori** dal budget dei 250 MB. Va avviata solo
  quando l'agente usa il browser e chiusa dopo un periodo di inattività.
- macOS e Linux: serve un browser Chromium installato; altrimenti si scarica Chrome for Testing al primo uso
  (strada E).

### B. Estensione AION per Chrome ed Edge (seconda fase)

È il modello di Claude in Chrome. Un'estensione MV3 usa `chrome.debugger` (CDP 1.3) sulle schede di un
**gruppo di schede** dedicato all'agente. Un piccolo host nativo, registrato dall'installer, la collega alla
shell.

**Come si fa:**

- L'installer per utente scrive la chiave `HKCU\Software\Google\Chrome\NativeMessagingHosts\<nome>` (ed
  equivalenti per Edge e Brave), senza diritti di amministratore. Su macOS e Linux è un file JSON.
- `allowed_origins` contiene solo l'ID della nostra estensione. Nessun `externally_connectable`, e un token di
  abbinamento su ogni canale: Claude in Chrome ha avuto una vulnerabilità ("ClaudeBleed", aprile 2026)
  proprio per un canale che si fidava di un'origine web.
- L'host nativo è un piccolo binario Rust che parla con la shell su named pipe. Il native messaging tiene
  vivo il service worker MV3 meglio di un WebSocket locale, e non apre porte.
- Strumenti: input tramite il debugger (eventi "trusted"), albero di accessibilità con riferimenti stabili da
  uno script iniettato (come Claude), screenshot con `Page.captureScreenshot`.
- Riferimenti da studiare, tutti con licenza compatibile: estensione di Playwright e `@playwright/mcp
  --extension` (Apache-2.0), Playwriter (MIT), BrowserMCP (Apache-2.0), Nanobrowser (Apache-2.0). Non usare
  `open-claude-in-chrome`: è una copia ricostruita di un'estensione proprietaria.

**Punti di forza:**

- Usa le sessioni, lo SSO aziendale, i passkey e il password manager che l'utente ha già: noi non tocchiamo
  credenziali.
- Accesso limitato alle schede del gruppo, non a tutto il profilo (meglio della strada C).
- Browser vero: il comportamento più naturale per i siti.
- Funziona su Windows, macOS e Linux.

**Punti deboli:**

- **Attrito di installazione:** estensione da installare, riavvio del browser per l'host nativo, abbinamento.
  Va ripetuto per ogni browser e profilo.
- **Barra gialla "è in fase di debug"** in tutte le finestre mentre il debugger è collegato. Non si può
  togliere nelle versioni distribuite dallo store.
- **Revisione degli store:** il permesso `debugger` con `<all_urls>` rallenta e rende incerta la revisione
  (Chrome Web Store: da pochi giorni a oltre 3 settimane nel 2026; Edge Add-ons: fino a 7 giorni lavorativi).
  Anche le correzioni urgenti passano dalla revisione. Va messo in conto un primo rilascio in mesi, non giorni.
- **PC aziendali:** `ExtensionInstallBlocklist`, `runtime_blocked_hosts`, policy sul native messaging. Si
  risolve con l'installazione forzata dall'IT (`ExtensionInstallForcelist`), che però richiede l'IT.
- **Prompt injection con l'identità vera:** la posta, la banca e i gestionali dell'utente sono a un clic.
  Servono tutte le difese della sezione Sicurezza.
- Firefox non ha `chrome.debugger` (bug aperto da 9 anni); Safari non è stato studiato.
- Fragilità note anche su Claude in Chrome: service worker che va in pausa nelle sessioni lunghe, dialoghi
  JavaScript che bloccano gli eventi, distacco quando l'utente apre DevTools.

### C. Collegamento al Chrome dell'utente (Chrome 144+)

Dal Chrome 144 l'utente può attivare il debug remoto in `chrome://inspect/#remote-debugging` (in Edge
`edge://inspect`). Strumenti come chrome-devtools-mcp `--autoConnect` si collegano e Chrome chiede
"Consenti" a ogni connessione. È ciò che Hermes fa con `/browser connect`.

- Pro: nessuna estensione, sessioni vere, strada ufficiale di Google.
- Contro: l'agente vede **tutto il profilo** (tutte le schede, cookie, storage); un passaggio manuale per
  l'utente; spesso bloccato dalle policy aziendali; chrome-devtools-mcp invia statistiche a Google per default
  (`--no-usage-statistics`).
- Uso consigliato: opzione avanzata nelle impostazioni, con avviso chiaro, per utenti esperti.

### D. La WebView2 di Tauri come browser dell'agente (scartata)

Tecnicamente possibile su Windows: una seconda finestra Tauri con cartella dati propria, guidata via
`ICoreWebView2::CallDevToolsProtocolMethod` direttamente dalla shell, senza porte.

Scartata perché:

- su macOS WKWebView non ha né CDP né WebDriver, e su Linux WebKitGTK ha solo WebDriver: servirebbe un
  secondo motore comunque;
- Google blocca dal 2021 il login nei browser incorporati (`disallowed_useragent`); su WebView2 il
  comportamento non è verificato e va messo in conto che fallisca su alcuni siti;
- la RAM della pagina navigata finisce nel processo dell'app; Tauri multiwebview richiede ancora la feature
  `unstable`.

Resta utile un'idea: mostrare **nella UI** un'anteprima del browser dell'agente con `Page.startScreencast`
(strada A), senza farlo navigare dentro la WebView.

### E2. Chromium incluso nell'app come visualizzatore, con CDP dalla shell

È il modello del browser integrato di Claude Desktop (che è un'app Electron, quindi ha già Chromium dentro).
L'idea è corretta e la licenza non è un problema: Chromium è BSD-3, compatibile con un prodotto chiuso
(servono solo gli avvisi di licenza). Per CEF ci sono anche binding Rust mantenuti dall'organizzazione
tauri-apps (`cef-rs`, crate `cef`), ma **non esiste un runtime CEF ufficiale e stabile per Tauri**: oggi
vorrebbe dire integrare CEF a mano accanto alla WebView di Tauri.

**Due decisioni da tenere separate.** Gli strumenti dell'agente sono gli stessi in tutti i casi: CDP, pilotato
dalla shell. Le strade differiscono solo su:

1. **chi distribuisce e aggiorna Chromium**: noi (CEF o Chromium incluso), oppure Microsoft e Google (Edge e
   Chrome installati, WebView2);
2. **dove si vede la pagina**: dentro la finestra di AION, oppure in una finestra del browser accanto.

| | Chromium incluso (CEF in finestra) | Edge/Chrome installato (strada A) | WebView2 (strada D, solo Windows) |
| --- | --- | --- | --- |
| Strumenti dell'agente | CDP in-process (`CefBrowserHost::SendDevToolsMessage`), nessuna porta né flag | CDP su pipe | CDP in-process (`CallDevToolsProtocolMethod`) |
| Pagina dentro la UI di AION | Sì, nativa | No: finestra separata, oppure anteprima in streaming (`Page.startScreencast`) | Sì, nativa |
| Peso dell'installer | **+100–250 MB** circa per piattaforma (da misurare) | 0 su Windows | 0 |
| RAM | Processi Chromium dentro l'app: centinaia di MB in più | Centinaia di MB, ma nel browser, solo quando serve | Condivisa con il runtime WebView2 |
| **Aggiornamenti di sicurezza** | **A carico nostro**: Chromium esce ogni 4 settimane con correzioni di sicurezza quasi ogni settimana. Un Chromium vecchio che naviga siti qualsiasi con i login dell'utente è un rischio serio | Microsoft e Google | Microsoft |
| Login Google | **Bloccato esplicitamente** per CEF dal 2021 | Funziona | Non verificato |
| Antivirus ed EDR | Meglio di A: nessun `--remote-debugging-*` | Regole Sigma/Elastic da gestire | Come CEF |
| Codec e DRM | Niente H.264/AAC proprietari né Widevine nelle build standard | Completi | Completi |
| Decisioni prese | **Rivede la decisione 3** ("nessun Chromium incluso") e l'obiettivo di leggerezza | Compatibile | Compatibile |
| Lavoro | Alto: integrazione CEF in Tauri, build per 3 sistemi, firma, aggiornamenti continui | Medio | Medio, solo Windows |

**Valutazione:**

- **CDP dalla shell: sì.** È la strada giusta per gli strumenti dell'agente in tutte le varianti.
- **Chromium incluso nell'app: non conviene come prima scelta.** Dà la pagina nativa nella UI e risolve il
  problema degli EDR, ma in cambio:
  - ci rende responsabili di un browser completo da tenere aggiornato ogni settimana;
  - fa perdere il login Google;
  - porta l'app al peso di Electron, che è stato scartato proprio per questo.
- **Per avere il browser "dentro" l'app senza includere Chromium:**
  - su Windows con la WebView2, che è già Chromium aggiornato da Microsoft (strada D, con il rischio del login
    Google da verificare);
  - su tutti i sistemi con un pannello che mostra in streaming il browser installato (`Page.startScreencast`)
    e gli inoltra mouse e tastiera (`Input.dispatch*`). Limiti da provare: latenza, input con IME, popup,
    finestre di scelta file, copia e incolla.
- **Quando riconsiderare CEF:** se lo spike mostra che EDR e policy aziendali bloccano la strada A sulla
  maggior parte dei PC dei clienti, oppure se Tauri rilascia un runtime CEF ufficiale e stabile.

**Cosa vuol dire "aggiornamenti a carico nostro".** Non serve clonare né compilare Chromium. La catena è:

1. il team di Chromium scrive le correzioni e rilascia Chrome stabile (una versione maggiore ogni 4
   settimane, più aggiornamenti di sicurezza in mezzo, a volte per vulnerabilità già sfruttate);
2. il progetto CEF prepara le build precompilate della versione nuova (`cef-builds.spotifycdn.com`), di solito
   con qualche giorno di ritardo;
3. **noi** aggiorniamo CEF nell'app, rifacciamo i test, firmiamo e pubblichiamo una release con l'updater;
4. **l'utente** deve installare l'aggiornamento: finché non lo fa, naviga con un Chromium vulnerabile.

Il lavoro di codice è poco, ma il ritmo è fisso e non lo decidiamo noi: almeno una release al mese, e una
release urgente ogni volta che esce una correzione critica. Ogni aggiornamento pesa decine di MB, perché
l'updater di Tauri non fa aggiornamenti differenziali. È lo stesso problema delle app Electron, molte delle
quali girano con un Chromium indietro di mesi. Con Edge e Chrome installati, invece, i punti 2–4 li fanno
Microsoft e Google, in automatico e in background.

Due mitigazioni, se si sceglie CEF: scaricarlo come componente separato, aggiornabile senza rilasciare tutta
l'app (come l'ambiente Python), e limitare la navigazione ai domini consentiti, così un Chromium in ritardo
visita meno siti sconosciuti.

Se si sceglie comunque di includere Chromium, conviene usare le build CEF precompilate e non compilare
Chromium in proprio (ore di build e decine di GB). Chrome for Testing non va bene per gli utenti finali:
Google lo dichiara solo per i test e non si aggiorna da solo.

### Browser integrato nella finestra: tutte le opzioni

Requisito di prodotto (15 dicembre 2026): il browser deve stare **dentro** la finestra di AION, perché è più
semplice per un utente normale. Deve funzionare su Windows, macOS e Linux, e il login Google deve funzionare.
Si accetta di gestire gli aggiornamenti di Chromium, se serve.

| Opzione | Dentro la finestra | 3 sistemi | Login Google | Strumenti dell'agente | Peso / RAM | Aggiornamenti | Maturità |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **I1. Pannello in streaming di Edge/Chrome installato** | Sì (immagini su `<canvas>`), con finestra vera per i casi speciali | Sì | **Sì**: per il login si mostra per un momento la finestra vera, senza CDP attivo | CDP | 0 MB nell'installer; RAM del browser solo quando serve | Microsoft e Google | Tecnica nota (Steel, Kernel, agent-browser, Hermes); da costruire |
| **I2. Tauri 3 con runtime CEF** | Sì, nativo | Sì | **Fragile**: nessun motore incorporato lo garantisce; funziona a volte con uno user agent onesto e coerente, mai provato su CEF | CDP integrato (`send_dev_tools_message`, pipe) | **+~100 MB** per installer, +200 MB circa di RAM | **Nostri**, ogni ~4 settimane | **Alpha** (settembre 2026) |
| I3. Electron accanto all'app, solo per il browser | Quasi: finestra separata che segue quella di AION | Parziale (no Wayland) | Fragile, come CEF | CDP maturo | +118 MB, +150–300 MB RAM | Nostri | Il collegamento tra finestre è fatto a mano |
| I4. Agganciare la finestra di Chrome a quella di AION | Sì, quando funziona | No: fragile su Windows, API private e Chromium modificato su macOS, impossibile su Wayland | Sì | CDP | 0 | Google | Solo OpenAI (Atlas, su macOS, con Chromium proprio) |
| I5. WebView2 di Tauri 2 | Sì | **Solo Windows** | Incerto | CDP solo su Windows | 0 | Microsoft | Stabile |
| I6. Servo, Ladybird, Qt WebEngine, Ultralight | — | — | No / scarso | Niente CDP (salvo Qt) | — | — | Immaturi o inadatti; Qt è LGPL e C++ |

**I1. Pannello in streaming (consigliata).** La shell avvia Edge o Chrome installati, con finestra vera ma
fuori dalla vista, con profilo dedicato. Chiede le immagini con `Page.startScreencast` e le disegna in un
`<canvas>` della UI di AION. Mouse e tastiera dell'utente arrivano al browser con `Input.dispatch*`.

- Funziona uguale sui tre sistemi, senza API private. È così che hanno iniziato quasi tutti i servizi di
  browser per agenti.
- Il login Google funziona perché è un browser vero. Durante il login su `accounts.google.com` la finestra vera
  va in primo piano, allineata al pannello, e l'agente non manda comandi; finito il login si torna al
  pannello.
- Limiti:
  - Fluidità: in locale ci si aspettano 15–30 immagini al secondo con 30–80 ms di ritardo (stima da misurare);
    Steel ne misurava 4–12 sul cloud.
  - Non passano nello streaming i menu a tendina nativi, le richieste di permesso, le autenticazioni di base e
    i dialoghi del sistema operativo. Si gestiscono uno per uno: `<select>` ridisegnati nella UI, scelta file con
    il dialogo di Tauri (`Page.setInterceptFileChooserDialog`), dialoghi JavaScript come finestre nostre,
    altrimenti si mostra la finestra vera.
  - Input da curare: tastiera (tabella dei tasti di Puppeteer, Apache-2.0), composizione IME, copia e incolla.
  - La finestra non va mai ridotta a icona: Chrome smette di disegnare. Va tenuta fuori schermo o dietro AION,
    con i flag `--disable-backgrounding-occluded-windows`, `--disable-renderer-backgrounding`,
    `--disable-background-timer-throttling`. Su macOS va verificato.
  - Restano le questioni della strada A: regole degli EDR sul debug remoto, policy aziendali.
- Lavoro stimato: medio, qualche migliaio di righe tra Rust e TypeScript. Riferimenti: steel-browser
  (Apache-2.0), protocollo di streaming di agent-browser, "Bot Screen" di Hermes per il passaggio di controllo
  tra agente e utente (l'agente si ferma finché l'utente ha il controllo).

**I2. Tauri 3 con runtime CEF.** Novità importante: Tauri 3 alpha (settembre 2026) ha un runtime CEF
**ufficiale**, `tauri-runtime-cef`, al posto della WebView di sistema, con CDP integrato e pipe privata. Però:

- **sostituisce** la WebView di sistema per tutta l'app: un binario usa un solo runtime, quindi anche la UI di
  AION gira su CEF. È, nei fatti, il passaggio a un'app di peso simile a Electron;
- non è verificato che più webview nella stessa finestra (UI + pannello browser) funzionino con CEF;
- **su Windows CEF gira senza sandbox** (da Chromium M138 il sandbox richiede la toolchain di Chromium). Per un
  browser che naviga siti qualsiasi con i login dell'utente è un rischio di sicurezza serio;
- il login Google non è garantito: Google dichiara che può bloccare i browser incorporati in un'altra app;
- è alpha: niente distribuzione ai clienti prima della beta di Tauri 3;
- comporta la migrazione da Tauri 2 a Tauri 3 di tutta la shell.

Da tenere d'occhio: con una beta stabile, un sandbox su Windows e un login Google provato, diventerebbe la
soluzione più pulita.

**Login Google, in generale.** Nessun motore incorporato lo garantisce nel 2026. Le app Electron che ci
riescono mandano a `accounts.google.com` uno user agent onesto e coerente con i Client Hints, ricevono la
versione "lite" del login e anche così le passkey falliscono. Mai mascherarsi da Chrome a metà: è proprio
ciò che fa scattare il blocco, ed è vietato da Google. Chromium sta sperimentando un login federato per i
browser con agenti (FedCM, "Agentic Federated Login", M148–154), ma per ora riguarda Chrome, non chi lo
incorpora.

**Raccomandazione per il browser integrato:**

1. **Prodotto: I1**, pannello in streaming di Edge/Chrome installato, con finestra vera solo per login Google
   e casi speciali. Unica opzione che oggi soddisfa insieme "dentro la finestra", "tre sistemi" e "login
   Google", senza aggiornamenti di Chromium a carico nostro e senza toccare la decisione 3.
2. **In parallelo: uno spike piccolo su Tauri 3 + CEF**, per verificare pannello accanto alla UI, login Google,
   RAM e peso. Si rivaluta alla beta di Tauri 3.
3. Scartate: Electron accanto all'app, aggancio di finestre, motori alternativi.

### F. Importare i cookie dal browser dell'utente (scartata su Windows)

Dal Chrome 127 su Windows i cookie sono protetti dalla App-Bound Encryption: le chiavi le rilascia solo un
servizio di Chrome che verifica il chiamante. Tutti gli aggiramenti noti sono tecniche da malware
(elevazione a SYSTEM, lettura della memoria, debug remoto sul profilo predefinito) e gli EDR li segnalano.
Anche Claude Cowork importa i cookie di Chrome ed Edge **solo su macOS**; su Windows e Linux solo da Firefox,
un sito alla volta, con banche, posta e SSO esclusi.

Per AION Desktop: nessuna lettura dei cookie di Chrome o Edge. Un'eventuale importazione da Firefox, un sito
alla volta e con conferma, si può valutare più avanti.

### G. Browser cloud (scartati per i siti con login)

Browserbase, Steel, Hyperbrowser e Anchor salvano i profili, cioè i cookie di sessione, sui loro server.
Significa:

- un responsabile del trattamento in più, con le sessioni attive degli utenti;
- traffico da IP di datacenter, che fa scattare controlli antifrode e nuovi login;
- il punto legale più debole: nella causa *Amazon v. Perplexity* il 30 novembre 2026 è stata respinta
  l'accusa contro Comet desktop (locale, guidato dall'utente) ma è rimasta in piedi quella contro la versione
  che manda i cookie a un browser cloud.

Contrario al principio "tutto in locale, segreti solo nel portachiavi". Accettabili al massimo per la
navigazione anonima, che però A già copre.

## Come fanno gli altri

| Prodotto | Browser dell'agente | Browser vero dell'utente | Note |
| --- | --- | --- | --- |
| **Claude Code Desktop** (luglio 2026) | Pannello con profilo pulito, opzione "Keep cookies", login anche Google OAuth | Claude in Chrome (estensione) | Approvazione per sito (una volta / sessione / sempre), classificatori sulle azioni di scrittura, impostazioni per admin |
| **Claude Cowork** (agosto 2026) | Profilo proprio, locale | Importazione cookie un sito alla volta (Chrome/Edge solo macOS, Firefox ovunque) | Banche, posta e SSO esclusi per default |
| **Claude in Chrome** (GA agosto 2026) | — | Estensione MV3 + host nativo | Modalità manuale / automatica con classificatore / senza conferme; mai acquisti, creazione account, trading |
| **ChatGPT desktop** | Browser integrato con profilo proprio; "Developer mode" con CDP | Estensione Chrome (Chrome, Edge, Brave, Opera, Vivaldi) | Atlas, il browser autonomo, è stato chiuso nel 2026 |
| **Hermes Agent** | Chromium locale per sessione (default), profilo persistente con `user_data_dir`, backend cloud, Camofox | `/browser connect` via CDP (Chrome 144+) o copia del profilo reale | Strumenti di basso livello: Python generato dal modello (`browser_exec`) e CDP grezzo; `browser_vault` per le credenziali senza esporle al modello |

Lezione comune: **profilo separato come default**, browser vero dell'utente come opzione esplicita,
permessi per sito e conferme sulle azioni che lasciano traccia.

## Architettura proposta per la strada A

### Chi fa cosa

| Pezzo | Dove | Ruolo |
| --- | --- | --- |
| Gestore del browser | Shell Rust | Trova il browser installato, lo avvia con profilo dedicato e pipe, lo mette nel Job Object, lo chiude dopo N minuti di inattività. Unico proprietario del processo, come per pi |
| Strumenti del browser | Server MCP `aion-browser` oppure estensione di pi | Espone a pi gli strumenti per navigare e agire (sotto) |
| Permessi | Estensione `aion-permissions` | Domini consentiti per profilo, conferme sulle azioni irreversibili, categorie bloccate |
| Anteprima | UI | Pannello opzionale con lo screencast del browser e i pulsanti "Ferma" e "Prendi il controllo" |

Da decidere nel prototipo: dove vive il client CDP.

- **Server MCP stdio**, compilato con Bun in un eseguibile, con playwright-core (Apache-2.0) e il canale
  `msedge`: il più veloce da scrivere; Playwright usa già la pipe per default.
- **Rust nella shell** (chromiumoxide, MIT/Apache) con un ponte verso pi: coerente con "la shell possiede i
  processi", ma serve un canale shell–pi per i tool, che oggi non esiste.
- Per un primo test senza codice: `@playwright/mcp --browser msedge --user-data-dir …` come server MCP di pi
  (richiede Node sul PC di sviluppo).

### Strumenti per il modello

Modello consolidato (Playwright MCP, agent-browser, Claude in Chrome): **albero di accessibilità compatto
con riferimenti**, screenshot solo quando servono.

| Tool | Scopo |
| --- | --- |
| `browser_navigate`, `browser_tabs` | Aprire URL, elencare e cambiare schede |
| `browser_snapshot` | Albero di accessibilità con riferimenti (`e12`), solo elementi utili, limitato in dimensione |
| `browser_click`, `browser_type`, `browser_select` | Azioni per riferimento |
| `browser_read` | Testo della pagina o di una sezione |
| `browser_screenshot` | Solo su richiesta o per pagine grafiche; clic per coordinate dietro un'opzione |
| `browser_wait`, `browser_dialog` | Attese e dialoghi JavaScript |
| `browser_handoff` | Restituisce il controllo all'utente (login, CAPTCHA, 2FA) e aspetta che finisca |

Note:

- Il benchmark web-agent-bench (2026) mostra tassi di successo quasi uguali tra Playwright MCP,
  agent-browser, browser-use e Stagehand (95–100%): conta di più la qualità del ciclo dell'agente. Un tool
  sottile e snapshot compatti bastano.
- Sui siti reali i numeri sono più bassi: su Online-Mind2Web (136 siti) i migliori agenti stavano tra il 30%
  e il 61% nel 2025. Va comunicato ai clienti come assistente supervisionato, non come automazione garantita.
- Niente campi password compilati dal modello. Un eventuale "vault" (come `browser_vault` di Hermes) deve
  prendere i valori dal portachiavi e scriverli nel campo senza farli passare dal contesto.

## Sicurezza

### Prompt injection

Nessun fornitore la considera risolta. Numeri pubblicati:

- Anthropic, Claude in Chrome: dal 23,6% all'11,2% di attacchi riusciti nel pilota (agosto 2025); 1,4% con
  Opus 4.5 e un attaccante adattivo (novembre 2025); circa 0% con i modelli della famiglia 5 e il
  classificatore delle azioni (agosto 2026).
- WASP (Meta, 2025): gli agenti iniziano a seguire istruzioni iniettate nel 16–86% dei casi; oggi completano
  l'obiettivo dell'attaccante solo nello 0–17%, ma la percentuale crescerà con le capacità.
- Brave ha mostrato iniezioni nascoste anche **dentro gli screenshot**: la visione non è un canale sicuro.
- Gartner (dicembre 2025) consiglia ai CISO di bloccare i browser con IA, salvo piloti su compiti a basso
  rischio. I clienti aziendali lo citeranno.

Conseguenza per noi: **i modelli locali piccoli sono meno robusti**. Con un modello locale il browser
dovrebbe partire in modalità di sola lettura o con conferma su ogni azione.

### Difese da implementare (in ordine di priorità)

1. **Domini per attività o per profilo**, con lettura separata dalla scrittura. Uscire dai domini consentiti
   chiede conferma (come le "Origin Sets" di Google).
2. **Conferma su ogni azione irreversibile**: invio, salvataggio di form, acquisto, cancellazione, upload,
   download, modifica di impostazioni. La card mostra cosa e verso quale sito. Usa il meccanismo già previsto
   in `aion-permissions` (`ctx.ui.confirm`).
3. **Categorie bloccate per default**: banche e pagamenti, criptovalute e trading, sanità, identità e fisco
   (SPID, CIE, Agenzia delle Entrate), password manager, console cloud e di amministrazione. L'admin le può
   sbloccare solo con conferma obbligatoria.
4. **Mai** password, codici OTP o numeri di carta inseriti dal modello; **mai** CAPTCHA risolti: si passa la
   mano all'utente (`browser_handoff`).
5. **Contenuto della pagina marcato come non fidato** nel contesto; un controllo deterministico sulle azioni
   (e in seguito un "critico" che vede solo l'azione e il dominio, mai la pagina, come lo User Alignment
   Critic di Google).
6. **Controllo dell'esfiltrazione**: avviso quando dati letti sul sito A finiscono in un form, URL o messaggio
   verso il sito B.
7. **Visibilità**: finestra o anteprima sempre visibile, pulsante "Ferma", registro delle azioni locale ed
   esportabile.
8. **Policy per l'IT** (ADMX/registro o MDM): disattivare la funzione, limitarne i domini, imporre la modalità
   manuale.

### Postura verso antivirus ed EDR

- Nessuna lettura di database di cookie o del profilo personale dell'utente; nessuna iniezione in processi.
- Debug sempre su pipe, mai su porta TCP; solo sul profilo di AION.
- Firma del codice di shell, host nativo e sidecar (già prevista per `pi.exe` e `uv.exe`).
- Guida per l'IT con processi, firmatario, regole Sigma/Elastic da regolare, e un documento di sicurezza con
  il flusso dei dati.
- Rispettare le policy del browser (`RemoteDebuggingAllowed`, blocklist delle estensioni): se l'IT le ha
  impostate, la funzione si disattiva con un messaggio chiaro, senza aggirarle.

## Privacy e aspetti legali

**GDPR:**

- Le pagine lette dall'agente contengono dati personali, anche di terzi (clienti, colleghi, corrispondenti), e
  vanno al provider LLM scelto. Per i clienti aziendali una **DPIA** è quasi certamente necessaria: conviene
  fornirne un modello.
- Minimizzazione: albero di accessibilità e testo limitato alla sezione utile invece di screenshot interi;
  oscuramento di IBAN, codici fiscali e carte prima dell'invio; mai cookie o header di autenticazione nel
  contesto.
- Il modello locale elimina il trasferimento a terzi: utile per i siti sensibili (a costo di robustezza).
- La telemetria non deve mai contenere URL o contenuti delle pagine: la class action contro Comet (novembre
  2026) nasce proprio da questo.

**Termini dei siti e responsabilità:**

- Molti siti vietano l'automazione (LinkedIn la vieta espressamente; Amazon dall'agosto 2026 chiede agli
  agenti di identificarsi). Nell'UE la sentenza *Ryanair v PR Aviation* (2015) permette ai siti di far valere
  questi divieti per contratto. Il rischio è soprattutto la sospensione dell'account dell'utente.
- *Amazon v. Perplexity* (USA): la Corte d'appello del Nono Circuito (agosto 2026) ha ritenuto che, se l'agente
  gira in locale su richiesta dell'utente, ad accedere al sito è l'utente. Non vale in Italia, ma indica che
  **esecuzione locale, cookie mai sui nostri server e azioni sempre avviate dall'utente** sono la posizione
  più difendibile.
- Nessun "stealth" o patch anti-rilevamento: è esattamente ciò di cui Amazon accusava Perplexity.
- Nei termini del prodotto: l'utente risponde del rispetto dei termini dei siti; usi vietati (scraping
  massivo, aggiramento di CAPTCHA, operazioni finanziarie regolate); limitazione di responsabilità.
- Da sentire un legale italiano sull'art. 615-ter c.p. (accesso abusivo) per l'automazione contraria ai
  termini di un sito: il rischio sembra basso per un utente che usa il proprio account, ma non ci sono
  precedenti.

## Piano proposto

| Passo | Contenuto | Uscita |
| --- | --- | --- |
| 0. Spike (1–2 settimane) | `@playwright/mcp` come server MCP di pi, Edge con profilo dedicato, su 5–10 siti reali dei clienti; prova su Windows con Defender e un EDR aziendale | Tasso di successo, token per passo, RAM di Edge, avvisi dell'antivirus |
| 1. Browser di AION | Gestore del browser nella shell, server `aion-browser`, regole in `aion-permissions`, card di conferma, pulsanti Ferma / Prendi il controllo, policy per l'IT | Funzione in beta, disattivabile |
| 2. Sicurezza | Categorie bloccate, controllo dell'esfiltrazione, test di prompt injection anche in italiano come gate di rilascio | Suite di test in CI |
| 3. Estensione AION | Estensione MV3 + host nativo Rust, gruppo di schede, pubblicazione su Chrome Web Store ed Edge Add-ons, installazione forzata per l'IT | Uso del browser vero dell'utente |
| 4. Opzione avanzata | Collegamento Chrome 144+ (`autoConnect`) nelle impostazioni | Per utenti esperti |

Documenti da preparare in parallelo: modello di DPIA, guida per l'IT (EDR e policy), clausole nei termini
del prodotto.

## Domande aperte

| Domanda | Perché conta |
| --- | --- |
| Su quali siti lo useranno i primi clienti? | Decide il set di prova dello spike e quanto serve l'estensione (siti con SSO aziendale) |
| I clienti hanno PC gestiti dall'IT? | Policy su debug ed estensioni possono bloccare A e B; serve coinvolgere l'IT presto |
| Il budget di RAM include il browser dell'agente? | Edge costa qualche centinaio di MB in più mentre è aperto |
| Client CDP in un server MCP (TypeScript) o nella shell Rust? | Velocità di sviluppo contro controllo dei processi |
| Il browser si usa anche nelle automazioni senza finestra? | Senza utente non si possono fare login, CAPTCHA o conferme: probabilmente solo sola lettura |
| Con modelli locali si abilita la scrittura? | Sono meno robusti alla prompt injection |

## Da verificare

- Comportamento del login Google dentro WebView2 (rilevante solo se si riconsidera la strada D).
- Se `RemoteDebuggingAllowed=false` blocca anche l'opzione di `chrome://inspect`.
- Se Edge usa la stessa App-Bound Encryption di Chrome.
- Se un'estensione installata per policy nasconde la barra del debugger (lo dice solo la documentazione di
  UiPath).
- Testo attuale dei termini di Amazon sugli agenti; data esatta della decisione del 30 novembre 2026 in
  *Amazon v. Perplexity*.

## Fonti principali

Consultate il 2026-12-15.

- Claude in Chrome: https://code.claude.com/docs/en/chrome ,
  https://claude.com/blog/claude-in-chrome-generally-available ,
  https://support.claude.com/en/articles/12902446-claude-in-chrome-permissions-guide
- Prompt injection, Anthropic: https://www.anthropic.com/research/prompt-injection-defenses
- Browser di Claude Code Desktop: https://code.claude.com/docs/en/desktop ; Cowork:
  https://claude.com/blog/cowork-built-in-browser
- Hermes Agent: https://hermesagent.com/docs/user-guide/features/browser
- Chrome 136 e debug remoto: https://developer.chrome.com/blog/remote-debugging-port ; Chrome 144
  auto-connect: https://developer.chrome.com/docs/devtools/agents/use-cases/auto-connect
- `chrome.debugger` e policy aziendali: https://developer.chrome.com/docs/extensions/reference/api/debugger ,
  https://developer.chrome.com/blog/debugger-enterprise-policy-restrictions
- Native messaging: https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- Playwright MCP ed estensione: https://github.com/microsoft/playwright-mcp ,
  https://playwright.dev/mcp/configuration/browser-extension ; Playwriter:
  https://github.com/remorses/playwriter ; chrome-devtools-mcp:
  https://github.com/ChromeDevTools/chrome-devtools-mcp ; agent-browser:
  https://github.com/vercel-labs/agent-browser
- WebView2 e CDP: https://playwright.dev/docs/webview2 ,
  https://learn.microsoft.com/microsoft-edge/webview2/concepts/webview-features-flags
- App-Bound Encryption: https://security.googleblog.com/2024/07/improving-security-of-chrome-cookies-on.html
- Sicurezza agentica di Chrome: https://blog.google/security/architecting-security-for-agentic/
- Brave su Comet: https://brave.com/blog/comet-prompt-injection/ ,
  https://brave.com/blog/unseeable-prompt-injections/
- WASP: https://arxiv.org/abs/2504.18575 ; Online-Mind2Web: https://arxiv.org/abs/2504.01382 ;
  web-agent-bench: https://github.com/nsosio/web-agent-bench
- Regole EDR: https://detection.fyi/sigmahq/sigma/windows/process_creation/proc_creation_win_browsers_remote_debugging/ ,
  https://www.elastic.co/guide/en/security/current/potential-cookies-theft-via-browser-debugging.html
- Gartner: https://www.theregister.com/2025/12/08/gartner_recommends_ai_browser_ban
- *Amazon v. Perplexity*: https://www.mediapost.com/publications/article/419778/perplexity-cant-shake-amazon-wargames-suit.html
- *Ryanair v PR Aviation*: https://www.pinsentmasons.com/out-law/news/website-operators-can-prohibit-screen-scraping-of-unprotected-data-via-terms-and-conditions-says-eu-court-in-ryanair-case
