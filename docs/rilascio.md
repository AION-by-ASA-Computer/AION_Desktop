# Rilascio: pubblicare una versione e installarla

Come si pubblica una versione di AION Desktop, come la installa chi la riceve (anche se non è ancora firmata), cosa resta
da provare alla prima release e come si attiverà la firma del codice.

Il repository è **pubblico** (`AION-by-ASA-Computer/AION_Desktop`) e resta tale: installer e aggiornamenti stanno nelle sue
[GitHub Releases](https://github.com/AION-by-ASA-Computer/AION_Desktop/releases). Nessun segreto passa dal repository: le chiavi
stanno nei secret di GitHub. Contesto e decisioni: [architettura.md](architettura.md) (sezioni Installer e Aggiornamenti).
Dettagli tecnici degli script e perché di ogni impostazione: [build/README.md](../build/README.md). La CI delle PR: [ci.md](ci.md).

## Cosa riceve l'utente

| Sistema | File | Come si aggiorna |
| --- | --- | --- |
| Windows x64 | `AION-Agents-Desktop_<versione>_x86_64-pc-windows-msvc-setup.exe` | Da sola |
| Windows ARM64 | `AION-Agents-Desktop_<versione>_aarch64-pc-windows-msvc-setup.exe` | Da sola |
| macOS Apple Silicon | `AION-Agents-Desktop_<versione>_aarch64-apple-darwin.dmg` | Da sola |
| macOS Intel | `AION-Agents-Desktop_<versione>_x86_64-apple-darwin.dmg` | Da sola |
| Linux x64 | `…_x86_64-unknown-linux-gnu.AppImage` e `….deb` | L'AppImage da sola; il `.deb` si reinstalla a mano |
| Linux ARM64 | `…_aarch64-unknown-linux-gnu.AppImage` e `….deb` | Come sopra |

Le build sono **native**, non incrociate: Windows ARM64 e Linux ARM64 si compilano su runner ARM (quest'ultimo in un container
Ubuntu 22.04, per avere la stessa base di glibc dell'x64). L'installer Windows è per utente, senza diritti di amministratore,
in italiano e inglese. Il `.deb` non si aggiorna da solo: l'app segnala la nuova versione e chiede di reinstallare il pacchetto.

I nomi dei file non hanno spazi: GitHub trasforma gli spazi in punti, e i checksum non corrisponderebbero più. Una release
completa contiene **18 file**: 8 installer (2 `-setup.exe`, 2 `.dmg`, 2 `.AppImage`, 2 `.deb`), 2 archivi `.app.tar.gz` (il
payload dell'updater su macOS, il `.dmg` non è usabile), 6 firme `.sig` (una per ogni `-setup.exe`, `.app.tar.gz` e `.AppImage`),
`SHA256SUMS.txt` e `latest.json`. Le persone usano solo gli installer; il resto serve all'aggiornamento automatico.

## Pubblicare una versione

1. **Alza la versione** negli stessi due file, con lo stesso numero (formato `X.Y.Z`):
   `version` in [`src-tauri/tauri.conf.json`](../src-tauri/tauri.conf.json) e in [`src-tauri/Cargo.toml`](../src-tauri/Cargo.toml)
   (aggiorna anche `Cargo.lock`, per esempio con `cargo check --manifest-path src-tauri/Cargo.toml`).
   Le versioni alpha escono come release normali `0.x`, non come pre-release (vedi sotto).
2. **Fai la PR** con la modifica e aspetta la CI verde, come per ogni altra modifica ([CONTRIBUTING.md](../CONTRIBUTING.md)).
3. **Crea il tag** sul commit unito nel branch predefinito e spingilo:

   ```bash
   git tag vX.Y.Z
   git push origin vX.Y.Z
   ```

   Il workflow [`release.yml`](../.github/workflows/release.yml) parte da solo. In alternativa si lancia a mano da
   Actions → *AION Desktop Release* → *Run workflow*, da qualsiasi branch: costruisce tutto e crea comunque solo una bozza
   (il tag viene creato alla pubblicazione).
4. **Il primo passo di ogni job controlla le versioni**: tag, `tauri.conf.json`, `Cargo.toml` e `Cargo.lock` devono dire lo
   stesso numero, altrimenti il job si ferma subito. Subito dopo, un secondo controllo verifica che l'updater sia configurato
   (vedi la sezione successiva).
5. **Ogni job** scarica pi e uv (con SHA-256 verificato), compila, apre l'installer finito e lancia da dentro `pi --version` e
   `uv --version` con `PI_OFFLINE=1`, poi carica i file con i loro checksum. I sei job sono indipendenti: se uno fallisce
   gli altri finiscono comunque, ma **non nasce nessuna bozza** finché tutte e sei le piattaforme non sono riuscite.
6. **Il job finale** controlla che i file siano tutti, unisce i checksum in `SHA256SUMS.txt`, scrive `latest.json` e crea una
   **bozza** di GitHub Release (se la bozza esiste già, per una nuova esecuzione, ne aggiorna i file). Non pubblica mai e rifiuta
   di toccare una release già pubblicata.
7. **Controlla la bozza** (Releases → la bozza `AION Agents Desktop vX.Y.Z`): ci sono tutti i file, le note dicono quali
   piattaforme sono firmate, almeno un installer si apre. Se vuoi note più lunghe nell'app, modifica la riga `notes` di
   `latest.json` nella bozza (di default è `AION Agents Desktop X.Y.Z`).
8. **Pubblica come release normale**, **non** come pre-release: l'app cerca `releases/latest/download/latest.json` e GitHub
   ignora le pre-release in `latest`. Solo da questo momento le app installate vedono la nuova versione; la bozza è invisibile.

Per annullare una versione non ancora pubblicata si elimina la bozza (e il tag, se serve). Una versione già pubblicata non si
modifica: se ne pubblica una nuova con numero più alto (`latest.json` offre solo versioni superiori a quella installata).

## Aggiornamenti automatici: configurazione una tantum

Gli aggiornamenti sono firmati con una coppia di chiavi **minisign** propria, gratuita e indipendente dai certificati Apple e
Microsoft. L'app rifiuta qualsiasi aggiornamento non firmato dalla chiave la cui metà **pubblica** è dentro di lei.
Finché i punti 1–3 non sono fatti, `release.yml` si ferma al passo *Check the updater configuration*, apposta (non esiste una
modalità senza chiave), e un'app compilata col segnaposto risponde `disabled` al controllo degli aggiornamenti.

1. Genera la coppia (scegli una password):

   ```bash
   pnpm tauri signer generate -w ~/.tauri/aion-updater.key
   ```

2. Incolla il contenuto di `~/.tauri/aion-updater.key.pub` in `plugins.updater.pubkey` di
   [`src-tauri/tauri.release.conf.json`](../src-tauri/tauri.release.conf.json), al posto di `REPLACE_WITH_MINISIGN_PUBLIC_KEY`,
   e fai il commit. La chiave pubblica non è un segreto.
3. Su GitHub, Settings → Secrets and variables → Actions, crea due **secret**:
   - `TAURI_SIGNING_PRIVATE_KEY`: il contenuto del file `~/.tauri/aion-updater.key`;
   - `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: la password scelta.
4. **Conserva una copia sicura** della chiave privata e della password (per esempio nel gestore di password dell'azienda).
   Se si perdono, **nessuna app installata potrà più aggiornarsi**: la versione successiva andrebbe installata a mano. Se
   trapelano, chiunque può firmare un aggiornamento per tutte le installazioni.

Regole da ricordare: ogni release va firmata con la stessa coppia; cambiare la chiave pubblica richiede una release di transizione
firmata con la chiave vecchia che contiene già quella nuova. Le build locali di prova usano una chiave usa e getta, mai quella vera
(vedi sotto).

## Come si installa una build non firmata

Finché la firma non è attiva (sezione finale), i sistemi mostrano avvisi. Sono previsti e non indicano un file danneggiato;
per verificare il download, confronta lo SHA-256 con `SHA256SUMS.txt` della release (`sha256sum -c SHA256SUMS.txt` su Linux,
`shasum -a 256 -c SHA256SUMS.txt` su macOS, `Get-FileHash` su Windows).

- **macOS**: apri il `.dmg` e trascina l'app in Applicazioni. Al primo avvio macOS dice che l'app non si può aprire. Vai in
  *Impostazioni di Sistema → Privacy e sicurezza*, scorri fino al messaggio sull'app bloccata e premi **Apri comunque**,
  poi conferma. Serve macOS 13 o successivo; scarica il `.dmg`
  giusto: `aarch64` per i Mac Apple Silicon, `x86_64` per quelli Intel. Alternativa da terminale:
  `xattr -dr com.apple.quarantine "/Applications/AION Agents Desktop.app"`.
- **Windows**: avvia il `-setup.exe`. SmartScreen mostra «Windows ha protetto il PC»: premi **Ulteriori informazioni** e poi
  **Esegui comunque**. Non servono diritti di amministratore: l'app si installa nel profilo dell'utente. Scegli `x86_64` per i
  PC Intel e AMD, `aarch64` per quelli con processore ARM (per esempio Snapdragon).
- **Linux**: per l'AppImage, `chmod +x <file>.AppImage` e poi si avvia con doppio clic o da terminale (se il sistema non ha FUSE:
  `<file>.AppImage --appimage-extract-and-run`). Per il pacchetto Debian o Ubuntu: `sudo apt install ./<file>.deb`.
  Le chiavi API si salvano nel Secret Service del sistema: serve un servizio attivo (gnome-keyring, KWallet o simili).

**Windows: Git for Windows.** Il tool `bash` di pi richiede Git for Windows, che non si include (licenza GPL). Se manca, l'app
mostra un avviso con il link `https://git-scm.com/download/win`; la chat funziona comunque, solo il tool `bash` no.

**Log per chi prova l'app** (utili in caso di problemi; non contengono chiavi né il testo delle chat): `~/Library/Logs/com.aion-asa.desktop/`
su macOS, `%LOCALAPPDATA%\com.aion-asa.desktop\logs\` su Windows, `~/.local/share/com.aion-asa.desktop/logs/` su Linux, file `aion-desktop.log`.

**Modelli locali su Windows ARM64**: il motore Strata non esiste per Windows ARM, quindi i modelli locali girano con llama.cpp su
CPU. I provider online non cambiano.

## Build locale di prova (senza CI)

Serve per provare un installer su questo computer prima di taggare. Gli script sono descritti in [build/README.md](../build/README.md).

- **Cartella di build fuori da iCloud**: con `CARGO_TARGET_DIR` dentro una cartella sincronizzata (per esempio la Scrivania con
  iCloud) `codesign` fallisce con «resource fork, Finder information, or similar detritus not allowed». Usa una cartella
  fuori, per esempio `CARGO_TARGET_DIR=/tmp/aion-target`. Gli script `build:release` e `smoke-test-bundle.mjs` la rispettano.
- **Chiave usa e getta per l'updater**: una build di release richiede una chiave di firma degli aggiornamenti. Per le prove:
  `pnpm tauri signer generate -w /tmp/aion-test.key`, poi passa la sua chiave pubblica con un file `--config` extra **fuori dal
  repository** e imposta `TAURI_SIGNING_PRIVATE_KEY_PATH`. Non usare mai la chiave vera.
- **Comandi**: `pnpm build:release` scarica pi e uv per il computer in uso e poi lancia `tauri build` con la configurazione di
  release. Per un solo formato, per esempio su un Mac Apple Silicon:

  ```bash
  node build/fetch-sidecars.mjs
  CARGO_TARGET_DIR=/tmp/aion-target pnpm tauri build --config src-tauri/tauri.release.conf.json --bundles app,dmg
  CARGO_TARGET_DIR=/tmp/aion-target node build/smoke-test-bundle.mjs --target aarch64-apple-darwin
  ```

- **Prova come un utente**: installa il `.dmg` in Applicazioni e aprilo dal Finder, non dal terminale (il `PATH` ridotto è quello
  vero); rinomina temporaneamente `pi/bin` per essere sicuro che l'app usi il pi incluso.

## Da verificare alla prima release

Cosa è stato provato: i controlli di CI esistenti, gli script di build con i loro test, build locali su macOS Apple Silicon con
chiave usa e getta, l'estrazione di un PDF con la coppia di versioni fissata (su un solo sistema). **Non è mai stato provato**
quanto segue; va fatto con la prima release e spuntato qui (copia l'elenco nella PR o nella issue della release):

- [ ] Prima esecuzione reale di `release.yml` su GitHub: tutti i passi, i permessi e la creazione della bozza.
- [ ] Le **sei** build native riescono, in particolare Windows ARM64 (alcune crate possono richiedere strumenti in più sul
      runner, per esempio clang) e Linux ARM64 nel container.
- [ ] Nomi e percorsi dei file prodotti su Windows e Linux coincidono con quelli attesi dallo script `collect-installers.mjs`
      (18 file); `latest.json` ha le sei piattaforme.
- [ ] Windows e Linux (x64 e ARM64) su macchine pulite, senza Node, Python, uv né Git: l'app parte, **nessuna finestra di
      terminale su Windows**, avviso di Git for Windows se manca.
- [ ] Il percorso completo su ogni sistema: salvare una chiave API → chat con tool e approvazione → allegare un PDF →
      chiudere e riaprire (chiave e chat presenti) → nessun processo `pi` rimasto → un secondo avvio porta in primo piano la
      finestra già aperta.
- [ ] Estrazione dei PDF con `pymupdf4llm==0.3.4` e `pymupdf==1.28.2` su tutte e sei le piattaforme, senza `pymupdf_layout`
      installato (verifica con `uv`); alternativa se fallisce: pypdfium2.
- [ ] **Aggiornamento da 0.1.0 a 0.1.1**: installa `0.1.0`, pubblica `0.1.1`, aggiorna dall'app e controlla che chat e chiavi
      restino. Su Windows la sostituzione dei file con `pi.exe` fermato, sulla AppImage l'aggiornamento sul posto, e che il
      riavvio funzioni insieme all'istanza singola.
- [ ] macOS: dopo l'aggiornamento il **Portachiavi** può chiedere di nuovo il permesso; controlla se succede. E, finché la
      build non è firmata, se dopo un aggiornamento automatico l'app riparte senza ripetere «Apri comunque».
- [ ] Linux: il Secret Service funziona con le chiavi API (anche nell'AppImage, senza `LD_LIBRARY_PATH` sbagliato).
- [ ] macOS Intel: l'app e pi partono (nessun Mac Intel è disponibile per prove locali).

Anche la **licenza del progetto** va decisa prima della distribuzione esterna: vedi la sezione «Decisione aperta» di
[architettura.md](architettura.md#decisione-aperta-licenza-del-progetto-e-pymupdf). Non blocca le build di prova.

## Firma del codice (Passo 7, non ancora attiva)

(«Passo 7» è il nome che i commenti di `release.yml` danno a questo lavoro.) Oggi gli installer sono non firmati (su macOS con firma ad hoc, che Apple Silicon richiede per avviare l'app). Va bene per i
test interni, non per i clienti. Il workflow ha già i passi di firma, ma partono **solo se i secret esistono**: finché mancano,
le build escono non firmate e le note della bozza lo dicono. Nessuno di questi percorsi è mai stato eseguito.

### macOS: Apple Developer ID e notarizzazione

1. Iscrivi l'organizzazione all'**Apple Developer Program** (circa 99 $ all'anno) e crea un certificato *Developer ID Application*.
   Esportalo come `.p12` e codificalo in base64.
2. Crea una password specifica per app su appleid.apple.com e annota l'identificativo del team.
3. Aggiungi i secret: `APPLE_CERTIFICATE` (il `.p12` in base64), `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`
   (per esempio `Developer ID Application: Nome (TEAMID)`), `APPLE_ID`, `APPLE_PASSWORD` (la password specifica per app),
   `APPLE_TEAM_ID`.

Con questi, il workflow importa il certificato in un portachiavi temporaneo, firma **prima del bundle** pi, i suoi file nativi
(`native/**/*.node`) e uv, e poi Tauri firma l'app e la notarizza. Tutto ciò che sta dentro l'app con il runtime protetto va
firmato con lo **stesso Team ID**, altrimenti pi non riesce a caricare i suoi moduli nativi. A pi serve solo l'entitlement
`allow-jit` (`src-tauri/entitlements.plist`).

### Windows: Azure Artifact Signing

1. Apri un account **Azure Artifact Signing** (già Trusted Signing; aperto alle organizzazioni UE) e fai verificare l'azienda:
   la verifica dura **da 1 a 30 giorni lavorativi**, conviene avviarla presto. Crea un account e un profilo di certificato.
2. Crea un'applicazione (service principal) con il permesso di firmare.
3. Aggiungi i **secret** `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET` e le **variabili** del repository
   (Settings → Secrets and variables → Actions → Variables) `AZURE_ARTIFACT_SIGNING_ENDPOINT`, `AZURE_ARTIFACT_SIGNING_ACCOUNT`,
   `AZURE_ARTIFACT_SIGNING_PROFILE`.

Con questi il workflow installa `artifact-signing-cli` (versione 0.12.0 fissata), firma `pi.exe`, `uv.exe` e i loro file nativi
prima del bundle e passa lo stesso strumento a Tauri come `signCommand` per l'app, l'installer e il disinstallatore.

### Dopo l'attivazione

- Fai una release di prova e controlla le note della bozza (deve dire `signed` per le piattaforme firmate), poi installa su una
  macchina pulita: niente più «Apri comunque» né SmartScreen (la reputazione di SmartScreen può comunque richiedere tempo).
- Controlla se il Portachiavi continua a chiedere il permesso dopo un aggiornamento.
- Aggiorna questo documento e togli l'avviso sulle build non firmate.
