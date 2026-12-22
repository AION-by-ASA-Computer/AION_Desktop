# Analisi: compatibilità dei plugin del marketplace Claude con AION

Data: 21 dicembre 2026. Catalogo: `anthropics/claude-plugins-official` al commit `c9308d8`, 316 voci.
Collegato a: `docs/piano-marketplace-plugin.md` (fasi 1–2 fatte).

## Come è stata fatta

- **Audit reale**: ogni voce è passata dal codice vero di AION (download a commit fisso + import con tutte le
  difese). È il test manuale `plugins::marketplace::tests::live_audit` (scarica tutto il catalogo, alcuni GB):
  `AION_AUDIT_OUT=audit.json cargo test --lib plugins::marketplace::tests::live_audit -- --ignored`.
- **Contenuto dei plugin**: albero dei file e file di configurazione (`plugin.json`, `.mcp.json`, `hooks.json`,
  `.lsp.json`) letti da GitHub; scansione di tutti i 2.778 `SKILL.md`.
- **Server MCP remoti**: per i 105 indirizzi senza credenziali dichiarate, una richiesta `initialize` anonima e la
  lettura dei metadati OAuth pubblici (RFC 9728 / RFC 8414), per sapere se serve un login e se pi può farlo da solo.
- **Capacità di pi 1.10**: documentazione del binario. MCP su stdio e HTTP streamable (non SSE); OAuth con
  registrazione dinamica (DCR) o Client ID Metadata Document (CIMD); niente elicitation né sampling; strumenti
  chiamati `mcp__<server>__<tool>`, la stessa convenzione di Claude (AION usa già `plugin_<plugin>_<server>`).

## Risultato in breve

| | Plugin |
|---|---:|
| Voci nel catalogo | 316 |
| **Rifiutate dall'import** | **75** |
| Installabili | 241 |
| … funzionano subito | 121 |
| … funzionano, ma AION ignora hooks/commands/agents | 39 |
| … chiedono una chiave o un valore (normale, la UI lo gestisce) | 10 |
| … chiedono un prerequisito sul computer (Node, uv, Docker…) o hanno skill con variabili di Claude | 71 |

Tra gli installabili, 11 hanno un server MCP che non può funzionare (vedi §3), ma tutti hanno anche skill utili.

## 1. Plugin rifiutati dall'import (75)

| Causa | Plugin | Esempi | Soluzione | Recupera |
|---|---:|---|---|---:|
| Link simbolici nel repository (`CLAUDE.md → AGENTS.md`, cartelle `skills` collegate) | 21 | supabase, canva, resend, base44, wix | Copiare i link che puntano **dentro** il plugin, saltare gli altri con un avviso. Oggi un solo link blocca tutto | ~21 |
| Troppo grande (oltre 500 file / 50 MB) | 17 | azure, vercel, posthog, salesforce-development, zoom-plugin | Per i download: saltare le cartelle di altri strumenti (`.github`, `.cursor-plugin`, `.codex-plugin`, `tests`…) e alzare i limiti (es. 3.000 file / 150 MB) | ~14 |
| Skill troppo lunga (oltre 50.000 caratteri) | 3 | confidence, netsuite-suitecloud, vanguard | Limite più alto per le skill importate; il limite attuale resta per l'editor delle skill personali | 3 |
| Nome di skill non valido (`pinecone:assistant`) o due skill con lo stesso nome | 2 | pinecone, postiz | Usare il nome della cartella se il nome non è valido; con due skill uguali, tenerne una e avvisare | 2 |
| Nessuna skill né server MCP: solo LSP | 13 | pyright-lsp, typescript-lsp, gopls-lsp | Nessuna: servono a scrivere codice in un IDE, non al pubblico di AION. Restano «Non disponibile» | – |
| Nessuna skill né server MCP: solo commands, agents, hooks o stili | 17 | commit-commands, code-review, feature-dev, asana, ralph-loop | Recuperabili solo con le fasi «commands» e «agents» (§4) | parziale |
| Commit non più su GitHub (404) | 1 | sumup | Nessuna (errore del catalogo) | – |
| Sorgente che esegue un comando | 1 | xcode | Nessuna | – |

Difetto trovato: il messaggio dei link stampa `Ok("…")` (un `Result` formattato con `{:?}`) in
`import::extract_entries`. Da correggere insieme al primo punto.

**Con i primi quattro interventi (1–2 giorni di Rust) gli installabili passano da 241 a circa 280 (89%).**

## 2. Prerequisiti dei server MCP locali

| Comando | Server | Cosa serve oggi | Soluzione proposta |
|---|---:|---|---|
| `npx` / `node` | 30 | Node.js installato dall'utente | **pi.exe è un eseguibile Bun 1.4.4**: con `BUN_BE_BUN=1` diventa un runtime Bun completo (verificato). `npx -y pkg` → `pi.exe x pkg` con quella variabile: niente da installare. Da provare pacchetto per pacchetto (Bun è compatibile con quasi tutto Node). Se Node è installato, usare Node |
| `uvx` / `uv` | 17 | uv installato dall'utente | AION ha già il suo `uv` (`python/mod.rs`): `uvx X` → `uv tool run X` con l'uv di AION |
| `bun` | 4 | Bun | Stesso trucco di pi.exe. Sono i plugin «canali» (discord, telegram, imessage, fakechat), poco utili in AION |
| `docker` | 2 | Docker Desktop | Nessuna: l'anteprima avvisa |
| script del plugin, `php`, `jbang`, `toolbox`, `fiftyone-mcp` | 5 | programmi specifici | Nessuna: l'anteprima avvisa |

Nota di sicurezza: molti server usano `pacchetto@latest`. Il codice del plugin è bloccato al commit, ma il
pacchetto npm/PyPI scaricato all'avvio no. Da dire nell'anteprima (oggi c'è già l'avviso «esegue un programma»).

## 3. Server MCP remoti (143 dichiarazioni, 105 indirizzi senza credenziali)

| Esito della prova | Indirizzi | Funziona in AION? |
|---|---:|---|
| OAuth con registrazione dinamica (DCR), con o senza CIMD | 80 | Sì: pi si registra da solo (Linear, Notion, Atlassian, Sentry…) |
| OAuth solo CIMD | 3 | Sì, ma pi si presenta con il documento di pi.dev (vedi sotto) |
| Risponde senza login | 12 | Sì (documentazione: Microsoft Learn, AWS Knowledge, Twilio, Mapbox…) |
| OAuth con client pre-registrato | 4 | **No**: Slack, HubSpot, Render, Bigdata accettano solo client registrati presso di loro |
| Header con token (`${GITHUB_PERSONAL_ACCESS_TOKEN}`, Zoom, PagerDuty…) | 25 | Sì: AION chiede il token e lo tiene nel portachiavi |
| Server locale dell'utente (`localhost`), URL vuoto o 404 | 4 | Solo se l'utente ha quel servizio |
| SSE legacy | 1 | No (pi non supporta SSE): paypal sandbox |

**Da correggere subito: identità OAuth di Claude.** Tre plugin dichiarano il client OAuth *di Claude*:
`mongodb-atlas` (`clientId: https://claude.ai/oauth/claude-code-client-metadata`), `render` (`clientId: claude`) e
`slack` (l'app Slack di Anthropic). Oggi `mcp::resolve_oauth` passerebbe quel `clientId` a pi: AION si
presenterebbe al servizio come Claude. Va impedito: togliere i `clientId` riconosciuti come di Anthropic (fatto, punto 1). MongoDB
però accetta solo CIMD, quindi richiede il documento CIMD di AION (§3bis). Slack e Render no: servono client registrati da AION, cioè la
strada dei **connettori verificati** («App di AION», §9 del piano).

**Identità con cui pi si registra.** Con DCR pi si chiama `pi`; con CIMD usa `https://pi.dev/oauth/client.json`.
Nella schermata di consenso l'utente vede «pi», non «AION». Proposta: impostare `clientName: "AION Desktop"`
(consentito dalla configurazione di pi, nessuna modifica a pi). In seguito, pubblicare un documento CIMD di AION
su un dominio AION e usarlo come `clientId` per i server che supportano CIMD.

Limite di pi da ricordare: niente **elicitation**. Riguarda soprattutto i server Google remoti (già esclusi per
ora) e pochi altri che chiedono dati durante una chiamata: la chiamata fallisce con un errore.

## 3bis. Login OAuth: cosa è automatico e cosa no

**Automatico, già oggi.** pi 1.10 implementa il flusso dell'MCP: risposta 401 → metadati della risorsa (RFC 9728) →
metadati del server di autorizzazione con controllo dell'issuer (RFC 8414) → registrazione dinamica (RFC 7591) →
login nel browser con PKCE e ritorno su `127.0.0.1` (RFC 8252) → rinnovo dei token. `aion-mcp` usa questa
implementazione e sposta i token nel portachiavi. Dal punto 1 del piano AION si registra come «AION Desktop» e non usa
mai i client di Claude dichiarati dai plugin. Funzionano così 80 dei 105 indirizzi remoti, fra cui Atlassian (Jira,
Confluence), Linear, Notion, Sentry, Monday, Canva, Vercel, Stripe, Zapier, GitLab, Intercom. Anche ClickUp
(`https://mcp.clickup.com/mcp`, DCR e CIMD verificati dai metadati): non è un plugin del catalogo pubblico ma un
connettore di claude.ai, quindi si aggiunge con «Aggiungi server MCP» e `{"url": "https://mcp.clickup.com/mcp"}`.

**Solo CIMD (3: MongoDB, Synthflow, Amazon Selling Partner).** Non accettano la registrazione dinamica. Serve un
documento CIMD di AION pubblicato su un dominio AION (`client_id` = URL del documento, `redirect_uris` su
`http://127.0.0.1/callback`), da passare come `clientId`. Da provare con un login reale (porta del ritorno).

**Servizi che vogliono un client registrato.** Nessun client riesce a fare login a questi servizi senza un'app
registrata: chi offre il login (VS Code e gli IDE Copilot, Cursor, claude.ai) usa la propria app; gli altri usano un
token personale.

| Servizio | Cosa chiede | Oggi in AION | Strada consigliata |
|---|---|---|---|
| GitHub | Né DCR né CIMD; GitHub App o OAuth App, con client secret (GitHub stesso avverte che in un'app desktop è leggibile e consiglia un'app dedicata) | Token personale (`GITHUB_PERSONAL_ACCESS_TOKEN`, come il plugin) | **App OAuth di AION** (connettore verificato): una OAuth App dedicata, secret incluso nell'app come fa la CLI `gh`, ritorno su porta fissa. Le organizzazioni possono doverla approvare. È il caso con più richieste |
| Slack | App Slack con client ID e secret (OAuth confidenziale), funzione MCP attiva, approvazione degli admin del workspace | Non funziona | App Slack di AION con distribuzione pubblica; da valutare i tempi di revisione di Slack |
| HubSpot | Ogni account crea la propria «MCP auth app» e usa client ID e secret; l'URL del plugin (`/anthropic`) è riservato a Claude | Non funziona | Campo «client ID e secret» inseriti dall'utente (app sua): non serve un'app di AION |
| Render | OAuth solo per i plugin ufficiali dei client; in alternativa chiave API come header `Authorization: Bearer` | Non funziona col login | Chiave API dell'utente nel portachiavi |
| Bigdata | Chiave API nell'header `x-api-key` (documentazione ufficiale) | Non funziona col login | Chiave API dell'utente nel portachiavi |
| Google, Microsoft 365 | App OAuth creata dall'azienda | Plugin inclusi `aion-gmail` e `aion-microsoft-365` | App generiche di AION: §9 del piano |

Fonti: GitHub, «Remote MCP Integration Guide for MCP Host Authors» (`github/github-mcp-server`, `docs/host-integration.md`);
docs.slack.dev, «Slack MCP server»; developers.hubspot.com, «Integrate with the remote HubSpot MCP server»;
render.com/docs/mcp-server; docs.bigdata.com, «MCP API integration». Metadati letti dal vivo il 21/12/2026.

## 4. Parti del formato Claude che AION ignora

| Componente | Plugin installabili che lo usano | Effetto oggi | Soluzione | Stima |
|---|---:|---|---|---|
| **commands** (`/nome`) | 34 (+ quelli fatti solo di commands) | Il comando non esiste, le skill funzionano | pi ha i *prompt template* con la stessa sintassi (`$ARGUMENTS`, `$1`): l'estensione `aion-plugins` li passa con `resources_discover` (`promptPaths`), la chat di AION mostra i comandi con `/`. È la fase 5 del piano | 2–3 giorni |
| **agents** (subagenti) | 32 | Non disponibili; le skill che dicono «usa il Task tool» vengono eseguite dal modello da solo | Strumento «subagente» in un'estensione AION (pi ha un esempio `subagent/`): un agente del plugin = un prompt di sistema e un elenco di strumenti | 3–5 giorni |
| **hooks** | 39 | Ignorati | **Non eseguirli in automatico.** Sono script (bash, python, node) lanciati a ogni prompt o strumento: router di skill, validatori, telemetria. Supportarli vorrebbe dire eseguire codice di terzi senza chiedere. Le skill funzionano senza. Eventualmente in futuro solo gli hook `SessionStart` che stampano testo, con consenso | – |
| **LSP** | 1 (+13 rifiutati) | Ignorato | Nessuna (non serve al pubblico di AION) | – |
| **output-styles** | 1 (+2 rifiutati) | Ignorato | Si potrebbero aggiungere alle istruzioni dell'agente. Valore basso | – |

## 5. Contenuto delle skill (2.778 `SKILL.md` di 249 plugin)

| Riferimento | Skill | Plugin | Effetto in AION | Soluzione |
|---|---:|---:|---|---|
| `${CLAUDE_PLUGIN_ROOT}`, `${CLAUDE_SKILL_DIR}`, `${CLAUDE_PLUGIN_DATA}` | 135 | 30 | Il modello legge la variabile letterale e il comando (`python ${CLAUDE_PLUGIN_ROOT}/scripts/x.py`) fallisce | In `aion-plugins`: evento `tool_result` di `read` sui file dei plugin attivi → sostituire le variabili con i percorsi veri (i file restano intatti, l'hash pure); evento `tool_call` di `bash` → stessa sostituzione nel comando. Mezza giornata |
| `mcp__…` (nomi di strumenti MCP) | 178 | 38 | Funzionano se il nome coincide: AION usa già lo schema di Claude `plugin_<plugin>_<server>` | Nessuna |
| `AskUserQuestion` | 158 | 43 | pi non ha lo strumento: il modello chiede in chat | Facoltativo: uno strumento AION «domanda con opzioni» nella UI |
| Task / subagenti | 117 | 50 | Il modello fa il lavoro da solo | Vedi agents (§4) |
| `WebFetch` / `WebSearch` | 74 | 40 | Dipende dagli strumenti web di AION (browser) | Nessuna |
| ``!`comando` `` (contesto dinamico) | 23 | 21 | Non eseguito: il modello vede il testo | Nessuna (eseguirlo vorrebbe dire lanciare codice al caricamento) |
| `allowed-tools` nel frontmatter | 397 | 56 | Ignorato: valgono i permessi di AION | Nessuna |

Molte skill contengono script (118 plugin hanno l'avviso «scripts»). Su Windows gli script `bash` richiedono la
bash che AION usa per lo strumento `bash`; quelli Python girano con l'ambiente Python di AION.

## 6. Piano proposto, in ordine

| # | Intervento | Dove | Effetto | Stima |
|---|---|---|---|---|
| 1 ✅ | Non passare mai i `clientId` OAuth di Anthropic; `clientName: "AION Desktop"` | `mcp.rs` (`is_claude_client`, `OAUTH_CLIENT_NAME`) | AION non si presenta come Claude; nel consenso si legge «AION Desktop». MongoDB Atlas resta escluso: accetta solo CIMD (§3bis) | fatto |
| 2 | Import più tollerante: link interni copiati, cartelle di altri strumenti saltate, limiti più alti per i download, skill lunghe, nomi non validi e doppi | `import.rs`, `manifest.rs` | +~40 plugin installabili (241 → ~280) | 1–2 g |
| 3 | Variabili `${CLAUDE_*}` sostituite in lettura e nei comandi | `aion-plugins.ts` | 30 plugin con script funzionanti | 0,5 g |
| 4 | `uvx`/`uv` con l'uv di AION | `mcp.rs` | 17 server senza installare nulla | 0,5 g |
| 5 | `npx`/`bun` con il Bun dentro pi.exe (`BUN_BE_BUN=1`), Node di sistema se presente | `mcp.rs`, `exec_path.rs` | 34 server senza installare Node (da provare sui 24 pacchetti) | 1–2 g |
| 6 | Compatibilità nel catalogo: l'audit gira periodicamente e AION pubblica un elenco «funziona / richiede X / parziale» mostrato sulle card prima di installare | CI + UI | L'utente sa cosa aspettarsi | 1–2 g |
| 7 | Commands come prompt template | `aion-plugins.ts`, UI chat | +34 plugin completi, recupero dei plugin fatti solo di commands | 2–3 g |
| 8 | Agents come subagenti | nuova estensione | +32 plugin completi | 3–5 g |
| – | GitHub, Slack, HubSpot, Render, Bigdata | vedi §3bis | Token personale oggi; app OAuth di AION dove conviene | §3bis |
| – | Hooks, LSP, SSE | – | Non supportati, per scelta o per limite di pi | – |

I punti 1–5 sono lavoro della shell e delle estensioni, senza toccare pi né `vendor/aion-agent`.
