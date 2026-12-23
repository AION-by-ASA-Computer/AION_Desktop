# Piano: catalogo AION di plugin e server MCP

Stato: **proposta**, con le decisioni del 22 dicembre 2026 (§9). Continua `docs/piano-marketplace-plugin.md` (fasi 1–3 fatte) e ne attua il §9,
«Connettori verificati». Dati sulla compatibilità: `docs/analisi-compatibilita-plugin.md`.

## 1. In breve

- **Si può fare, e il motore c'è già.** Un repository GitHub con `.claude-plugin/marketplace.json` è già un catalogo
  valido per l'app: basta aggiungerlo da «Fonti». Manca renderlo predefinito, riconoscibile, sicuro e aggiornabile.
- **Il formato resta quello di Claude**, con un blocco `aion` in più. Claude Code ignora i campi che non conosce, quindi
  lo stesso repository funziona anche lì.
- **«Solo il JSON» basta per i server remoti che registrano il client da soli** (DCR) e per quelli senza login. Non basta
  per GitHub, Slack, HubSpot, Asana e Box: il JSON non sostituisce un'app OAuth registrata.
- **I server MCP Python di AION possono stare nel repository** e partono dalla cartella installata, senza passare da
  PyPI. Provato con uv (§3).
- **I servizi che vogliono un'app registrata** seguono il modello di Gmail e Microsoft 365: l'app la crea il cliente (§6bis).
- **Il lavoro vero è la manutenzione**: ogni voce col badge AION va provata, aggiornata e, se serve, ritirata.

## 2. Cosa manca oggi nel catalogo pubblico

Prova del 22/12/2026: richiesta `initialize` anonima e lettura dei metadati OAuth pubblici. «Manca» = il servizio non
compare in nessuna delle 316 voci di `anthropics/claude-plugins-official` al commit `c9308d8`.

| Gruppo | Servizi | Cosa serve |
|---|---|---|
| Mancano, login automatico (DCR) | ClickUp, Todoist, Calendly, Fireflies, Granola, Gamma, Make, Webflow | Solo il JSON |
| Manca, senza login | DeepWiki | Solo il JSON |
| Ci sono, ma chiedono un client registrato | GitHub, Slack, HubSpot, Asana, Box | App OAuth creata dal cliente (§6bis); per GitHub basta anche un token personale |
| Google Drive e Calendar (server MCP di Google) | Rispondono a `initialize` senza login; gli strumenti useranno l'account | Estendere il connettore Google già fatto per Gmail (Rust) |

**Limite della prova**: i metadati dicono che il servizio *dichiara* la registrazione automatica, non che accetti AION.
Alcuni potrebbero ammettere solo client approvati. Ogni voce entra nel catalogo solo dopo un login reale da AION Desktop.

## 3. Tipi di voce

| Tipo | Contenuto nel repository | Esempio |
|---|---|---|
| A. Remoto | `plugin.json` + `.mcp.json` con l'URL | ClickUp |
| B. Remoto con chiave | Come A, più un campo `userConfig` con `sensitive: true` (va nel portachiavi) | GitHub con token |
| C. Locale pubblicato da altri | `.mcp.json` con `npx`/`uvx` e **versione esatta**, mai `@latest` | Un server npm o PyPI |
| D. Plugin di terzi su GitHub | Solo la voce nell'indice, con repository e SHA | Plugin della community |
| E. Server Python di AION | Come A, più il codice in `server/` | I server già sviluppati da AION |

Il catalogo raccoglie quindi sia i plugin di AION sia quelli già pubblicati da altri. Questi ultimi (C e D) si
**indicano**, non si copiano: restano dell'autore, con la sua licenza e il suo nome sulla card. Non si ripetono le 316
voci del catalogo pubblico, che l'app mostra già: si aggiunge ciò che manca o che AION ha provato e configurato.

### Server Python (tipo E)

```text
plugins/odoo/
  .claude-plugin/plugin.json
  .mcp.json
  server/server.py          dipendenze dichiarate in testa al file (PEP 723)
  server/server.py.lock     versioni esatte di tutte le dipendenze (uv lock --script)
```

```json
{
  "mcpServers": {
    "odoo": {
      "command": "uv",
      "args": ["run", "--locked", "--script", "${CLAUDE_PLUGIN_ROOT}/server/server.py"],
      "env": { "ODOO_URL": "${user_config.url}", "ODOO_API_KEY": "${user_config.api_key}" }
    }
  }
}
```

«Installa» copia i file. Al primo avvio uv scarica Python, se manca, e le librerie, nella propria cache e non nella
cartella del plugin. Prova del 22/12/2026 su Windows, fuori dall'app:

- **Il server di esempio della guida di AION_Agents** parte così e risponde a `initialize` e `tools/list`: circa 4-6
  secondi con le librerie già scaricate. Al primo avvio vanno aggiunti il download e l'installazione (cache di 77 MB).
- **`odoo_mcp_server` di AION_Agents non parte così com'è**: legge le credenziali e si collega a Odoo all'avvio.
- **Il file `.lock` è indispensabile**: con la sola versione di `fastmcp` fissata, una sua dipendenza è cambiata e il
  server non partiva più.

Regole per adattare un server esistente:
- credenziali lette dentro gli strumenti, non all'avvio, come chiede già la guida di AION_Agents;
- nessun import da `src.`: `smb_files` e `charts` lo fanno all'avvio, `ocr_mcp`, `stt_mcp` e `odoo_mcp_server` dentro
  alcuni strumenti. Quelle parti vanno riscritte o tolte;
- nessun `print()`: lo standard output è il canale MCP;
- licenze delle librerie compatibili con un prodotto chiuso;
- limite dell'app: 500 file e 50 MB per plugin. L'app scarica lo zip dell'intero repository anche per una sola voce,
  quindi niente modelli, dati o librerie incluse.

**Il repository è pubblico, quindi lo è anche il codice.** Un server riservato, o fatto per un solo cliente, non va qui:
si distribuisce come zip e si importa con «Importa», che esiste già.

C con `npx` richiede ancora Node sul PC dell'utente (punto 5 dell'analisi di compatibilità).

## 4. Il repository

Nome proposto: `AION-by-ASA-Computer/aion-plugins`. **Pubblico**, perché l'app scarica senza credenziali. Separato da
AION_Agents, dove non si scrive nulla del desktop.

```text
aion-plugins/
  plugins/<id>/
    .claude-plugin/plugin.json     nome, versione, descrizione, userConfig
    .mcp.json                      il server
    server/                        solo per i server Python di AION
    skills/<nome>/SKILL.md         facoltativo: insegna all'agente a usare il servizio
    entry.json                     dati per l'indice: categoria, homepage, blocco `aion`
  external/<id>.json               voci di tipo D: repository, SHA, dati per l'indice
  schema/                          JSON Schema di entry.json e external
  scripts/                         validazione, generazione dell'indice, controllo degli endpoint
  .github/                         CODEOWNERS, modello di PR, workflow
  README.md  CONTRIBUTING.md  SECURITY.md  LICENSE
```

`.claude-plugin/marketplace.json` è **generato**, mai scritto a mano. Esempio di voce:

```json
{
  "name": "clickup",
  "displayName": "ClickUp",
  "description": "Search, create and update ClickUp tasks and documents.",
  "category": "productivity",
  "homepage": "https://clickup.com",
  "version": "1.0.0",
  "source": "./plugins/clickup",
  "aion": {
    "sha256": "<hash dei file del plugin>",
    "auth": "oauth",
    "testedOn": "2026-12-22",
    "description": { "it": "Cerca, crea e aggiorna attività e documenti di ClickUp." }
  }
}
```

E il suo `.mcp.json`:

```json
{ "mcpServers": { "clickup": { "type": "http", "url": "https://mcp.clickup.com/mcp" } } }
```

### Regole

- L'URL viene dalla documentazione ufficiale del fornitore, con il link nella PR. Non si copia l'elenco dei connettori
  di claude.ai e non si usano mai client OAuth di Anthropic.
- **Nessun segreto**: né chiavi né client secret. Un client ID pubblico si può scrivere.
- Niente loghi nel repository: l'app usa già le icone dei siti. Nella descrizione si dice chi gestisce il server, senza
  far pensare a una partnership.
- Id stabili: rinominare vuol dire aggiungere una riga in `renames`; ritirare vuol dire `renames: {"id": null}`.
- Ogni modifica ai file di un plugin aumenta la sua `version`.
- Licenza di JSON, skill e server AION: Apache-2.0, la stessa di AION_Agents, da cui vengono i server. Le voci di terzi tengono la loro.

### Controlli automatici

- **Su ogni PR**: schema; id valido, unico e non riservato; `https` obbligatorio; versioni dei pacchetti esatte; niente
  `!comando`, `headersHelper`, `clientSecret` o link simbolici; ricerca di segreti; `version` aumentata.
- **Per i server Python**: avvio senza credenziali, elenco degli strumenti, `.lock` aggiornato, vulnerabilità e licenze.
- **Ogni settimana**: endpoint raggiungibili e metadati OAuth invariati. Se qualcosa cambia si apre una issue.
- **A mano prima del merge**: login reale, una chiamata di lettura, esito scritto nella PR.

### Pubblicazione

`main` riceve le PR. Dopo il merge la CI genera l'indice, lo firma e pubblica tutto sul ramo `stable`, che solo la CI
può scrivere. L'app segue `stable`: un merge sbagliato non arriva agli utenti prima dell'approvazione del rilascio.

## 5. Sicurezza

Un catalogo predefinito arriva a tutti gli utenti: chi controlla il repository può proporre a tutti un programma da
eseguire. Difese, oltre all'anteprima di oggi:

1. **Accessi**: tutti possono leggere e scaricare, solo poche persone possono pubblicare. Ramo protetto, due approvazioni, CODEOWNERS, 2FA.
2. **Firma dell'indice** con minisign e chiave diversa da quella dell'updater, già prevista da `architettura.md`. La
   chiave privata sta in un *environment* GitHub con approvazione manuale; l'app contiene solo quella pubblica.
3. **Hash per voce** (`aion.sha256`) dentro l'indice firmato: l'app lo confronta con i file scaricati. Senza, la firma
   coprirebbe l'elenco ma non i contenuti.
4. **Numero progressivo** nell'indice firmato: l'app rifiuta un indice più vecchio di quello che ha.
5. **Badge deciso da Rust** in base a fonte, firma e hash, mai da un campo del JSON: un altro catalogo potrebbe
   scriversi «verificato» da solo.

Il badge vuol dire «configurazione controllata e provata da AION». **Non** garantisce il server remoto, che il
fornitore può cambiare in ogni momento, e la UI lo deve dire.

## 6. Modifiche all'app desktop

| # | Modifica | File |
|---|---|---|
| 1 | **Due fonti predefinite**, AION per prima. Oggi l'app ne gestisce una sola (`OFFICIAL_ID`). Per le fonti predefinite il repository è sempre quello nel codice, anche se `marketplaces.json` ne indica un altro | `marketplace.rs`, `market-catalog.ts` |
| 2 | **Stesso id in due cataloghi**: «Installato» oggi guarda solo il nome, quindi `github` risulterebbe installato in entrambi. Va confrontata anche la fonte. L'anteprima deve dire che l'installazione sostituisce l'altra | `MarketSection.tsx`, `PluginsPage.tsx`, `MarketEntryView.tsx` |
| 3 | **Blocco `aion`**: oggi il parser lo scarta. Leggere hash, tipo di accesso, data della prova, descrizione italiana | `marketplace.rs`, `entities.ts` |
| 4 | **Firma e hash** (§5). `hash_tree` usa il separatore del sistema: su Windows dà un hash diverso da quello della CI. Va normalizzato a `/`, tenendo conto degli hash già in `installed.json` | `marketplace.rs`, `import.rs` |
| 5 | **UI**: sezione «Selezionati da AION» in alto, badge, filtro per fonte, etichetta «Accesso con account», «Serve una chiave» o «Pronto» già sulla card | `MarketSection.tsx`, `MarketEntryView.tsx`, `PluginReader.tsx`, `it.json`, `en.json` |
| 6 | **Aggiornamenti** (fase 4 del piano precedente). Per le voci AION si confronta l'**hash**, non il commit: il commit del catalogo cambia a ogni merge, anche se il plugin è identico | `store.rs`, `marketplace.rs`, UI |
| 7 | **Voci ritirate**: `renames: null` viene letto ma non usato. Mostrare «Ritirato da AION» su chi l'ha installato, senza disinstallare da soli | `marketplace.rs`, UI |
| 8 | **uv incluso per i server dei plugin**: oggi `uv` e `uvx` si cercano solo tra i programmi del PC, mentre l'app include già il suo uv. Usare quello, con le cartelle e il proxy già gestiti da `apply_uv_state`, e un messaggio «Preparazione in corso» al primo avvio | `mcp.rs`, `python/mod.rs`, UI |
| 9 | **Connettori con app del cliente** (§6bis) | `connectors/`, UI |

Nessuna modifica a pi, a `vendor/aion-agent` o alle estensioni. Da aggiornare anche `docs/architettura.md`.

**Limite di rete**: ogni aggiornamento del catalogo costa una chiamata all'API GitHub per fonte, con un tetto di 60
all'ora per indirizzo IP. Con due fonti, circa 30 PC nella stessa ora dietro la stessa rete aziendale lo raggiungono.
L'app continua con la copia locale. Se diventa un problema, l'indice firmato si pubblica su un dominio AION.

## 6bis. Servizi con app registrata dal cliente

Come per Gmail e Microsoft 365: l'amministratore del cliente crea l'app presso il fornitore, l'utente incolla client ID
e secret in AION (il secret va nel portachiavi) e fa «Accedi». AION non registra app proprie.

| Servizio | App del cliente | Ritorno del login | Chi deve intervenire | Note |
|---|---|---|---|---|
| GitHub | Sì, con secret | `127.0.0.1`, qualsiasi porta: come Gmail | Chi amministra l'organizzazione, se limita le app | Funziona anche un token personale, senza app |
| HubSpot | Sì, è la strada prevista: ID, secret e PKCE | L'indirizzo va registrato: serve una porta fissa | Chi gestisce l'account | |
| Slack | Ammesse solo app interne o del Marketplace: quella del cliente dovrebbe rientrare tra le interne | `localhost` a porta fissa, con PKCE attivo; altrimenti HTTPS | L'amministratore del workspace | Un'app unica di AION richiederebbe il Marketplace |
| Asana | Sì, «MCP app» | Indirizzo esatto; `localhost` non documentato | L'amministratore, se blocca le app | Da provare |
| Box | Sì, creata nella Admin Console | Indirizzo registrato; `localhost` non documentato | L'amministratore Box | Da provare |

Fonte: documentazione dei fornitori letta il 22/12/2026. Nessun login ancora provato.

**Un connettore generico, non uno per servizio.** Oggi `connectors/` conosce solo Google e Microsoft, scritti nel codice.
Proposta: un terzo tipo che legge dal catalogo gli indirizzi di login e di token, i permessi, la porta e la guida per
creare l'app. La shell fa l'accesso, rinnova il token e lo aggiunge alle richieste con un relay locale, come per Gmail.
Così un servizio nuovo richiede di norma solo un JSON.

Vincolo: questi indirizzi si accettano **solo dal catalogo AION firmato**, perché ricevono il secret del cliente. Da un
altro catalogo sarebbero un modo per rubarlo.

**Cosa resta fuori**: chi non ha un amministratore disponibile o un piano che permette di creare app, e i servizi che
non accettano il ritorno su `localhost`.

## 7. Fasi

Ogni fase si chiude con un risultato usabile.

| Fase | Contenuto | Fatta quando |
|---|---|---|
| **0. Prova** (in corso) | Cartella locale `AION_Plugins` con 6 voci (Calendly, ClickUp, DeepWiki, Fireflies, GitHub, Todoist), importate una per una. Test manuale `local_catalog` in `marketplace.rs` | Le voci si installano; login e una lettura riusciti in chat |
| **1. Repository** | Struttura, schema, script, CI, regole, ramo `stable`; prime 9 voci del §2 e un server Python di AION | Una PR sbagliata viene bloccata; l'indice si genera da solo |
| **2. App, base** | Modifiche 1, 2, 3, 5 e 8, senza badge | Un'installazione nuova mostra il catalogo AION per primo; il server Python parte su un PC senza uv |
| **3. Fiducia** | Modifica 4: firma, hash, numero progressivo, badge | Test: indice alterato, file alterato e indice vecchio rifiutati |
| **4. Ciclo di vita** | Modifiche 6 e 7 | Una versione nuova appare come aggiornamento; una voce ritirata è segnalata |
| **5. Connettori** | Modifica 9: connettore generico, poi GitHub, HubSpot, Slack, Asana e Box; Google Drive e Calendar | Per ogni servizio, login e una lettura riusciti con un'app creata come farebbe il cliente |

Le fasi 1 e 2 possono procedere in parallelo una volta fissato il formato del blocco `aion`. **Le fasi 2 e 3 devono
uscire nella stessa release**: il catalogo predefinito non va distribuito agli utenti prima della firma.

## 8. Alternative scartate

- **Registro MCP ufficiale** (`registry.modelcontextprotocol.io`) come fonte diretta: è in anteprima, dichiara una
  moderazione minima o nulla e chiede alle app di non leggerlo direttamente. È utile a noi per trovare candidati.
- **Un formato JSON nostro**: servirebbe un secondo parser e si perderebbero skill, `userConfig` e la compatibilità con
  Claude Code.
- **Catalogo dentro l'app**: ogni nuova voce richiederebbe una release. Resta giusto per i connettori con codice Rust,
  come Gmail e Microsoft 365.
- **Fork del marketplace di Claude**: 316 voci da mantenere, senza coprire quelle mancanti.

## 9. Decisioni

**Prese il 22/12/2026**
- Il repository si chiama `aion-plugins` e contiene sia plugin di AION sia voci che indicano plugin già pubblicati da altri.
- Si parte dai servizi di altri che mancano nel catalogo Claude. I server Python di AION vengono dopo: per ora c'è solo
  quello di Odoo, da adattare.
- Approvano le voci due colleghi. Licenza: Apache-2.0.
- Dal 22/12/2026 il repository è pubblico: l'app lo legge senza token. Le **build di sviluppo** accettano in «Fonti» anche il
  percorso assoluto di una cartella con il catalogo, riletta a ogni apertura della pagina, per provare i plugin prima di
  pubblicarli. Le versioni distribuite no.
- Il catalogo è una fonte **predefinita e non rimovibile** (`AION-by-ASA-Computer/AION_Plugins`) e i suoi plugin stanno nella
  sezione «Verificati da AION». Se il repository non è raggiungibile, la sezione mostra un avviso.
- I servizi che richiedono un'app registrata usano l'app del cliente, come Gmail e Microsoft 365.

**Aperte**
1. Chi dei due approvatori custodisce la chiave di firma.
2. Contributi esterni: proposta di accettare solo issue all'inizio.
