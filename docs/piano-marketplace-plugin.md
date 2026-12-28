# Piano: marketplace dei plugin (Claude) con pi e Rust

Stato: **proposta**. Cambia una decisione di `docs/architettura.md` («Plugin e skill», fase successiva: «nessun
marketplace esterno»): andrà aggiornata quando il piano è approvato.

## 0. Decisioni prese

- **Connettori verificati con app OAuth di AION.** Come fa Claude: AION registra una volta le proprie app presso i
  fornitori, il client ID sta nel catalogo e l'utente fa solo «Accedi». L'app dell'azienda resta un'impostazione
  avanzata per l'IT che la vuole. I server sono quelli ufficiali dei fornitori: AION non scrive server MCP.
- **Gmail e Microsoft 365: due plugin inclusi separati** (`aion-gmail`, `aion-microsoft-365`), con l'app OAuth
  creata dall'azienda dell'utente. Le app generiche di AION restano da decidere (§9).
- **Ora: marketplace dei plugin in formato Claude**, installato dalla shell Rust ed eseguito da pi.

## 1. Cosa c'è oggi

- **Rust** (`src-tauri/src/plugins/`) legge i plugin Claude (`plugin.json`, `skills/`, `.mcp.json`, `userConfig`).
  Importa in due passi: `inspect` copia in staging con le difese (niente `..` né symlink, limiti di file e byte,
  valori MCP `!comando` rifiutati), l'utente vede l'anteprima, poi `install`. Registra versione, origine e SHA-256 in
  `installed.json`. Le parti non supportate (commands, agents, hooks…) sono elencate come «ignorate».
- **pi** esegue: l'estensione `aion-plugins` passa al modello le skill dei plugin attivi per l'agente; `aion-mcp`
  avvia i server MCP dei plugin con il client di pi (connessioni, strumenti, OAuth con registrazione dinamica), con i
  token nel portachiavi.
- Mancano solo il **catalogo** (cosa esiste) e il **download** (prenderlo da GitHub).

## 2. Il marketplace Claude in numeri

Analisi di `anthropics/claude-plugins-official` (`.claude-plugin/marketplace.json`, 316 voci). Per 313 è stato letto
il contenuto al commit indicato: 2 non sono raggiungibili e 1 è di tipo `command`.

**Componenti dei plugin**

| Componente | Plugin che lo hanno | In AION |
|---|---|---|
| Skill (`SKILL.md`) | 254 | ✅ già supportate |
| Server MCP (`.mcp.json`) | 139 | ✅ già supportati (vedi tabella sotto) |
| Hooks | 54 | ❌ eseguono codice a ogni evento: restano ignorati |
| Commands (`commands/*.md`) | 52 | 🟡 possibili come *prompt template* di pi (§4) |
| Agents (sotto-agenti) | 45 | ❌ pi non ha sotto-agenti: ignorati |
| LSP server | 12 | ❌ ignorati |

- **187 plugin su 313 (60%) contengono solo skill e/o MCP**, quindi funzionano per intero già oggi:
  - 92 solo skill;
  - 77 skill + MCP;
  - 18 solo MCP.
- Molti degli altri funzionano in parte: le skill e gli MCP sì, il resto viene ignorato e l'anteprima lo dice.
- Una trentina non offre nulla di utilizzabile (solo hooks o commands, o struttura non standard): vanno nascosti o
  marcati come «non compatibile».

**Tipi di server MCP** (circa 170 server nei 139 plugin)

| Tipo | Server | Cosa serve in AION |
|---|---|---|
| Remoto HTTP senza configurazione | 106 | Niente: OAuth con registrazione dinamica fatto da pi (es. Linear, Notion, Atlassian, Sentry) |
| Remoto con intestazione `${TOKEN}` | 15 | Un campo da compilare (token, portachiavi), già gestito da `userConfig` (es. GitHub con PAT) |
| Remoto con `oauth.clientId` | 3 | App OAuth **di Claude** (es. Slack): non riusabile, serve un'app di AION (connettori verificati) |
| Locale `uvx`/`uv` | 17 | Python uv sul PC (AION lo installa già per il suo ambiente Python) |
| Locale `npx`/`node` | 17 | Node.js sul PC |
| Locale `bun`, `docker`, altri | 10 | Il programma relativo: avviso nell'anteprima |

## 3. Chi fa cosa: Rust installa, pi esegue

| Compito | Chi | Perché |
|---|---|---|
| Leggere e mettere in cache i marketplace | Rust (`marketplace.rs`) | Rete con il proxy di sistema, nessun codice di terzi eseguito |
| Scaricare un plugin a una versione precisa | Rust (`download.rs`) | Stesse difese dell'import di oggi |
| Controlli, anteprima, installazione, registro | Rust (`import.rs`, `store.rs`), già esistenti | Nulla da riscrivere |
| Aggiornamenti | Rust | Confronto tra la versione installata e quella del catalogo |
| Skill per agente | pi (`aion-plugins`), già esistente | |
| Server MCP, OAuth dei server remoti | pi (`aion-mcp`), già esistente | |
| Commands → comandi `/` | pi (prompt template), **nuovo e facoltativo** | Formato compatibile (§4) |
| `pi install`, `pi mcp add` | **non usati** | Formato diverso (pacchetti pi), estensioni eseguite dentro pi, token su disco, `mcp.json` ignorato da AION |

## 4. Componenti Claude e cosa diventano

- **skills/**: come oggi.
- **.mcp.json / mcpServers / userConfig**: come oggi. Novità: un server con `oauth.clientId` (app di Claude) viene
  segnalato nell'anteprima come «richiede un'app del fornitore». Si installa, ma il login probabilmente fallisce
  (da provare su Slack).
- **commands/** (facoltativo, fase 5): i comandi Claude sono Markdown con `description` e `$ARGUMENTS`/`$1`, la stessa
  sintassi dei *prompt template* di pi. `aion-plugins` li dichiara a pi con l'evento `resources_discover`
  (`promptPaths`). Limiti:
  - `!`comando`` non viene eseguito e resta testo (più sicuro);
  - `allowed-tools` viene ignorato;
  - i template si caricano all'avvio o al reload, quindi o valgono per tutti i plugin installati o il cambio agente fa
    un reload (da misurare);
  - serve un modo per invocarli dalla chat della UI (completamento `/`).
- **agents/, hooks/, lspServers, bin/**: ignorati e mostrati come tali, come oggi.

## 5. Flusso di installazione

```text
UI «Scopri» ─► marketplace_list ──────────────► cache (plugins/.marketplaces/<id>.json)
  «Installa» ─► plugin_market_inspect(mkt, plugin)
                 1. risolve la sorgente in (repo GitHub, commit, sottocartella)
                 2. scarica codeload.github.com/<repo>/zip/<commit>  (limite di byte durante il download)
                 3. estrae con le difese di import.rs e prende la sottocartella
                 4. import::inspect(cartella) ─► ImportPreview + sorgente + compatibilità
  Anteprima (dialogo di oggi) ─► import_install (di oggi) ─► installed.json con {marketplace, plugin, repo, commit}
  Chat ─► aion-plugins (skill) / aion-mcp (server) come per ogni plugin
```

**Versione bloccata.** Ogni versione di un repository git ha un codice univoco: lo SHA del commit. Si scarica sempre
un commit preciso, non «l'ultima versione». Così si installa proprio ciò che l'anteprima ha mostrato, e una modifica
dell'autore diventa un aggiornamento da accettare. Regole per tipo di sorgente:

| Sorgente nel marketplace | Come si risolve |
|---|---|
| `"./plugins/x"` (percorso relativo) | Repository del marketplace, al commit letto durante l'ultimo aggiornamento del catalogo |
| `{source: "url", url, sha}` | Quel repository a quello SHA |
| `{source: "git-subdir", url, path, sha}` | Idem, sottocartella `path` |
| `{source: "github", repo, ref?/sha?}` | Senza SHA, il ref si converte in SHA con l'API GitHub e l'anteprima lo mostra |
| `command`, `npm`, host diversi da GitHub | Rifiutati (eseguono codice o richiedono npm). Altri host git in seguito |

Altri dettagli:
- **Id**: nome del plugin nel marketplace, con le regole di oggi (kebab-case, `aion` e `personal` riservati). Lo
  stesso id da un'altra fonte è un'installazione «sostituisce», con l'avviso che esiste già.
- **`renames`** del marketplace: si seguono per riconoscere un plugin installato che ha cambiato nome.
- **Rete**: download da `codeload.github.com` (non soggetto al limite di 60 richieste/ora dell'API senza token). L'API
  serve solo per convertire un ref in SHA. Proxy di sistema come per i modelli. Offline si usa la cache del catalogo.
- **Requisiti**: l'anteprima controlla se `npx`, `uvx`, `bun` e `docker` esistono (`exec_path.rs`) e avvisa se
  mancano.

## 5bis. Icone dei plugin

Il `marketplace.json` di Claude non ha un campo icona (campi presenti: `name`, `displayName`, `description`,
`author`, `category`, `tags`, `homepage`, `source`, `version`, `skills`, `strict`, `lspServers`). Le icone che
Claude mostra vengono quindi da fuori dal file. Proposta, in ordine di preferenza:

1. **Icona dichiarata** dal catalogo AION (campo `aion.icon`) per i verificati.
2. **Favicon del sito `homepage`** (es. `linear.app`, `notion.so`), scaricata dalla shell e messa in cache in
   `plugins/icons/`.
3. **Avatar del proprietario GitHub** della sorgente (`https://github.com/<owner>.png`): c'è per ogni plugin con
   sorgente GitHub ed è il logo dell'azienda per i plugin ufficiali (stripe, makenotion, getsentry…).
4. Altrimenti la tessera con l'iniziale (`PluginGlyph`).

Le immagini le scarica Rust (proxy di sistema, limite di dimensione, solo PNG/ICO/SVG ripulito o convertito) e la
WebView le riceve come dati, senza contattare siti esterni. Le icone dei plugin installati si conservano accanto al
registro.

## 6. Fonti e fiducia

- **Fonti**:
  - il marketplace ufficiale di Claude, sempre attivo (non rimovibile, così il catalogo non resta mai vuoto) e
    mostrato nella UI come «Catalogo pubblico», senza il nome del repository;
  - repository GitHub che contengono un `marketplace.json`, aggiunti dall'utente;
  - cartella o zip, come oggi.
- **Badge**: «Verificato da AION» solo per il catalogo AION (connettori, §9). I plugin di Claude ufficiale mostrano
  l'autore e la fonte («Anthropic · marketplace ufficiale»). Tutto il resto è «Community». L'avviso di oggi su script
  e server resta per tutti.
- AION non rivede i 316 plugin. Se vorremo promuoverne alcuni a «verificati», entreranno nel catalogo AION con il loro
  SHA (§9).

### Plugin esclusi per la licenza

Controllo del 24 dicembre 2026 sulle 316 voci del commit `c9308d8`. L'app toglie dal catalogo ufficiale 25 plugin
(`src-tauri/src/plugins/excluded.rs`, con il motivo accanto a ogni nome), così non si vedono e non si installano:

- **vietati o limitati per noi**: `claude-security` (solo prodotti Anthropic), `sonarqube` (niente AI esterna al
  programma), `zocks-advisor` (uso commerciale solo con consenso);
- **proprietari o con limiti**: `remember`, `sentry-cli`, `pigment`, `databricks`, `mergify`, `unity`, `zyte-web-data`,
  `semgrep`, `legalzoom`;
- **GPL e AGPL**: `build-with-wordpress`, `postiz`;
- **senza licenza**: `browser-use`, `circleback`, `clay`, `figma`, `learn-with-coursera`, `prisma`, `servicenow-sdk`,
  `sonatype-guide`, `vanguard-advisor-tools`;
- **licenza non verificabile** (repository non raggiungibile): `sumup`, `vibe-prospecting`.

Le voci aggiunte dopo quel commit non sono state controllate: il controllo va ripetuto prima di ogni release. Restano
una scelta dell'utente le fonti aggiunte a mano e i link GitHub; un plugin già installato non viene toccato.

## 7. Fasi

| Fase | Contenuto | Stima |
|---|---|---|
| 1 ✅ | `download.rs`: zip GitHub a un commit, limite di 200 MB sull'archivio durante lo stream, estrazione della sola sottocartella con le difese dell'import (`import::extract_repo_subdir`), poi `import::inspect_as` con l'id del marketplace. Comando `plugin_github_inspect`. Test con server locale e test manuale `live_github` (Linear, Notion, Stripe) | fatta |
| 2 ✅ | `marketplace.rs`: fonti seguite (`plugins/marketplaces.json`; senza file = solo l'ufficiale), catalogo in cache (`plugins/.marketplaces/<id>.json`, letto a un commit preciso), risoluzione delle sorgenti (relative, `url`, `git-subdir`, `github`; `command`/`npm`/`pip`/altri host «Non disponibile» con motivo), `renames`, comandi `marketplace_list/refresh/add/remove/icons`, `plugin_market_inspect`, `plugin_link_inspect` (link incollato, ref → commit con l'API GitHub); sorgente registrata in `installed.json` e mostrata nel dettaglio; icone (`icons.rs`, §5bis). UI: sezione «Marketplace» con categorie, ricerca, «Mostra altri», dialoghi «Installa da GitHub» e «Fonti». Prova reale: 315 voci installabili su 316, icone per 39 delle prime 40 | fatta |
| 3 ✅ | Pagina della voce di catalogo (`MarketEntryView.tsx`): scarica e ispeziona il plugin all'apertura (stessa staging dell'installazione), verdetto di compatibilità (`compatibility.ts`: «Funziona subito», «Da configurare», «Serve un programma sul computer» con i programmi mancanti rilevati dalla shell (`McpServerInfo.missing`), «Non funziona in AION»), skill leggibili prima di installare (`plugin_staged_skill_get`), server MCP con comando o URL esatto, parti ignorate; «Installa» apre l'anteprima sulla stessa copia, che viene scartata se si esce senza installare. Nuove pagine di dettaglio plugin e lettura skill (colonna «Dettagli», indice delle sezioni) | fatta |
| 4 | Aggiornamenti: badge «Aggiornamento disponibile» sulla card, aggiornamento tramite anteprima (avvisa se cambiano server o comandi) | 1–2 giorni |
| 5 | Facoltativa: commands come prompt template di pi e `/` nella chat | 2–3 giorni (dopo una prova di fattibilità) |

Le fasi 1–3 danno già un marketplace funzionante: circa 190 plugin interi, più quelli parziali.

## 8. Punti aperti

1. ~~Il marketplace Claude ufficiale è attivo di default o lo aggiunge l'utente?~~ Deciso: sempre attivo, non rimovibile, chiamato «Catalogo pubblico» nella UI.
2. ~~I plugin non compatibili: nascosti o visibili e disattivati?~~ Deciso per le sorgenti non scaricabili: visibili con «Non disponibile» e il motivo. Da decidere per quelli scaricabili ma senza skill né MCP utilizzabili (analisi successiva).
3. MCP locali che richiedono Node: chiediamo di installarlo o lo installiamo noi (come uv)?
4. Commands (fase 5): li vogliamo?

## 9. Connettori verificati

- Catalogo AION firmato (minisign, chiave diversa dall'updater), nello stesso formato del marketplace più un blocco
  `aion` per voce: client ID OAuth di AION, scope, contenuto verificato (SHA-256).
- Broker OAuth nella shell (PKCE su `127.0.0.1`, refresh, portachiavi) per i server che non registrano il client da
  soli: GitHub (il server remoto richiede la licenza Copilot, altrimenti PAT), Slack.
- **Gmail** (fatto, app dell'azienda): server remoto ufficiale di Google, `gmailmcp.googleapis.com/mcp/v1`. La shell
  fa l'accesso e un relay su `127.0.0.1` (`connectors/google_mcp.rs`) aggiunge il token e mostra le approvazioni di
  Google (elicitation), che pi non gestisce.
- **Microsoft 365** (fatto, app dell'azienda, sola lettura per default; comando e permessi modificabili dalla pagina): server locale `@softeria/ms-365-mcp-server` a versione
  fissata, con il token Graph passato dalla shell e rinnovato quando restano meno di 30 minuti. Account personali
  esclusi. Limite noto: un singolo turno più lungo della durata residua del token fallisce.
- **Prove con app reali**: accesso a Microsoft 365 riuscito il 22/12/2026. Dopo una modifica agli URI in Entra, Microsoft
  può rispondere `AADSTS50011` per qualche minuto: basta riprovare. Accesso a Gmail e scrittura su
  Microsoft 365 ancora da provare.

### App generiche di AION: costi e tempi (dicembre 2026)

| | Google (Gmail) | Microsoft 365 |
|---|---|---|
| Verifica | Brand (2-3 giorni lavorativi), poi scope *restricted* («several weeks») | Editore verificato: gratis, minuti se l'account partner è già verificato |
| Valutazione di sicurezza | CASA ogni 12 mesi se i dati passano da un server di terzi; $500-4.500 per il laboratorio secondo la pagina Google Health API, 2-6 settimane | Nessuna obbligatoria |
| Senza verifica | Massimo 100 utenti e avviso | Consenso degli utenti di altri tenant bloccato |
| Resta comunque | Quota di 5.000 richieste al giorno per progetto, condivisa fra tutti i clienti; oltre si paga dal 1/4/2027 | `Mail.Read`, `Calendars.Read`, `Tasks.Read` esclusi dal consenso utente predefinito: serve l'amministratore di ogni cliente |

Da chiarire con Google prima di partire: se CASA serve anche a un'app che tiene i dati sul PC ma li manda al provider
del modello, e se quel passaggio rispetta le regole *Limited Use*.

### Server di Google o alternative

Dal 1/2/2027 gli agenti AI esterni devono usare i server MCP di Google o `gwscli`; l'uso interno a un'azienda è
esente, se un super amministratore lo attesta. Tool propri sulla Gmail API resterebbero quindi possibili solo con
l'app dell'azienda. Costi: `search_threads` vale 10 richieste (circa 500 ricerche al giorno gratis per progetto; poi
$5 ogni 1.000). Fonti: <https://developers.google.com/workspace/gmail/api/guides/quotas>,
<https://developers.google.com/workspace/guides/quota-usage-tiers>,
<https://developers.google.com/workspace/guides/quota-pricing>, <https://workspace.google.com/terms/ai-tools/>,
<https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/manage-app-consent-policies>.
