# Piano: catalogo AION di plugin e server MCP

Stato: **proposta** (22 dicembre 2026). Continua `docs/piano-marketplace-plugin.md` (fasi 1–3 fatte) e ne attua il §9,
«Connettori verificati». Dati sulla compatibilità: `docs/analisi-compatibilita-plugin.md`.

## 1. In breve

- **Si può fare, e il motore c'è già.** Un repository GitHub con `.claude-plugin/marketplace.json` è già un catalogo
  valido per l'app: basta aggiungerlo da «Fonti». Manca renderlo predefinito, riconoscibile, sicuro e aggiornabile.
- **Il formato resta quello di Claude**, con un blocco `aion` in più. Claude Code ignora i campi che non conosce, quindi
  lo stesso repository funziona anche lì.
- **«Solo il JSON» basta per i server remoti che registrano il client da soli** (DCR) e per quelli senza login. Non basta
  per GitHub, Slack, HubSpot, Asana e Box: il JSON non sostituisce un'app OAuth registrata.
- **Il lavoro vero è la manutenzione**: ogni voce col badge AION va provata, aggiornata e, se serve, ritirata.

## 2. Cosa manca oggi nel catalogo pubblico

Prova del 22/12/2026: richiesta `initialize` anonima e lettura dei metadati OAuth pubblici. «Manca» = il servizio non
compare in nessuna delle 316 voci di `anthropics/claude-plugins-official` al commit `c9308d8`.

| Gruppo | Servizi | Cosa serve |
|---|---|---|
| Mancano, login automatico (DCR) | ClickUp, Todoist, Calendly, Fireflies, Granola, Gamma, Make, Webflow | Solo il JSON |
| Manca, senza login | DeepWiki | Solo il JSON |
| Ci sono, ma chiedono un client registrato | GitHub, Slack, HubSpot, Asana, Box | Token personale dove il servizio lo accetta, altrimenti un'app OAuth |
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
| E. Server scritto da AION | Codice in un repository suo, pacchetto su npm o PyPI; nel catalogo una voce di tipo C | Futuri server AION |

Perché il codice dei server (E) sta fuori dal catalogo:
- l'app scarica lo zip dell'**intero** repository anche per installare una sola voce: deve restare piccolo;
- un plugin importato può avere al massimo 500 file e 50 MB, quindi niente `node_modules`;
- test, versioni e licenze di un server hanno un ciclo proprio.

Il tipo E cambia la decisione del piano precedente («AION non scrive server MCP»). Conviene riservarlo ai casi in cui
non esiste un server ufficiale.

C ed E oggi richiedono Node o uv sul PC dell'utente. Lo risolvono i punti 4 e 5 dell'analisi di compatibilità (uv di
AION, Bun dentro `pi.exe`), da fare prima di puntare su questi tipi.

## 4. Il repository

Nome proposto: `AION-by-ASA-Computer/aion-plugins`. **Pubblico**, perché l'app scarica senza credenziali. Separato da
AION_Agents, dove non si scrive nulla del desktop.

```text
aion-plugins/
  plugins/<id>/
    .claude-plugin/plugin.json     nome, versione, descrizione, userConfig
    .mcp.json                      il server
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
- Licenza dei JSON e delle skill: proposta MIT, da confermare. Le voci di terzi tengono la loro.

### Controlli automatici

- **Su ogni PR**: schema; id valido, unico e non riservato; `https` obbligatorio; versioni dei pacchetti esatte; niente
  `!comando`, `headersHelper`, `clientSecret` o link simbolici; ricerca di segreti; `version` aumentata.
- **Ogni settimana**: endpoint raggiungibili e metadati OAuth invariati. Se qualcosa cambia si apre una issue.
- **A mano prima del merge**: login reale, una chiamata di lettura, esito scritto nella PR.

### Pubblicazione

`main` riceve le PR. Dopo il merge la CI genera l'indice, lo firma e pubblica tutto sul ramo `stable`, che solo la CI
può scrivere. L'app segue `stable`: un merge sbagliato non arriva agli utenti prima dell'approvazione del rilascio.

## 5. Sicurezza

Un catalogo predefinito arriva a tutti gli utenti: chi controlla il repository può proporre a tutti un programma da
eseguire. Difese, oltre all'anteprima di oggi:

1. **Accessi**: ramo protetto, due approvazioni, CODEOWNERS, 2FA.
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

Nessuna modifica a pi, a `vendor/aion-agent` o alle estensioni. Da aggiornare anche `docs/architettura.md`.

**Limite di rete**: ogni aggiornamento del catalogo costa una chiamata all'API GitHub per fonte, con un tetto di 60
all'ora per indirizzo IP. Con due fonti, circa 30 PC nella stessa ora dietro la stessa rete aziendale lo raggiungono.
L'app continua con la copia locale. Se diventa un problema, l'indice firmato si pubblica su un dominio AION.

## 7. Fasi

Ogni fase si chiude con un risultato usabile.

| Fase | Contenuto | Fatta quando |
|---|---|---|
| **0. Prova** | Repository con 3 voci (DeepWiki, ClickUp, Todoist), aggiunto a mano da «Fonti». Nessuna modifica all'app | Le tre voci si installano; login e una lettura riusciti in chat |
| **1. Repository** | Struttura, schema, script, CI, regole, ramo `stable`; prime 9 voci del §2 | Una PR sbagliata viene bloccata; l'indice si genera da solo |
| **2. App, base** | Modifiche 1, 2, 3 e 5, senza badge | Un'installazione nuova mostra il catalogo AION per primo |
| **3. Fiducia** | Modifica 4: firma, hash, numero progressivo, badge | Test: indice alterato, file alterato e indice vecchio rifiutati |
| **4. Ciclo di vita** | Modifiche 6 e 7 | Una versione nuova appare come aggiornamento; una voce ritirata è segnalata |
| **5. Estensioni** | Google Drive e Calendar; token per GitHub; app OAuth di AION (GitHub, Slack); uv e Bun inclusi; primi server AION | Una decisione per ciascuna |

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

## 9. Decisioni da prendere

1. Nome del repository e licenza (proposta: `aion-plugins`, MIT).
2. Chi approva le voci e chi custodisce la chiave di firma. Servono almeno due persone.
3. Contributi esterni: proposta di accettare solo issue all'inizio, PR esterne più avanti.
4. Server scritti da AION: se sì, quali per primi.
5. App OAuth di AION per GitHub e Slack: sono i servizi più richiesti che il solo JSON non risolve bene.
