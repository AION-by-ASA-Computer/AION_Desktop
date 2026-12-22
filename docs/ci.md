# CI, regole delle PR e contribuzione

Come funziona la integrazione continua di AION Desktop e come si lega alle regole di contribuzione.
È la versione desktop di quanto già in uso su AION Agents; per la guida pratica vedi [CONTRIBUTING.md](../CONTRIBUTING.md).

## Mappa dei file

| File | Scopo |
|------|-------|
| [.github/workflows/ci.yml](../.github/workflows/ci.yml) | Pipeline principale: UI, shell Rust, vincoli, licenze, sicurezza |
| [.github/workflows/release.yml](../.github/workflows/release.yml) | Su tag `v*` o avvio manuale: compila i sei installer e crea una bozza di GitHub Release ([rilascio.md](rilascio.md)) |
| [.github/workflows/governance.yml](../.github/workflows/governance.yml) | Lint dei workflow (actionlint) e controllo ortografico (typos) |
| [.github/workflows/pull-request.yml](../.github/workflows/pull-request.yml) | Titolo della PR in formato Conventional Commits |
| [.github/workflows/osv-scanner.yml](../.github/workflows/osv-scanner.yml) | Vulnerabilità delle dipendenze (PR: solo le nuove; settimanale: tutte) |
| [.github/workflows/stale.yml](../.github/workflows/stale.yml) | Chiusura di issue e PR inattive |
| [.github/dependabot.yml](../.github/dependabot.yml) | Aggiornamenti settimanali di Actions, npm e Cargo |
| [.github/CODEOWNERS](../.github/CODEOWNERS) | Revisori obbligatori (`asa-core`) |
| [.github/BRANCH_PROTECTION.md](../.github/BRANCH_PROTECTION.md) | Ruleset del branch predefinito e check obbligatori |
| [.github/pull_request_template.md](../.github/pull_request_template.md), [ISSUE_TEMPLATE/](../.github/ISSUE_TEMPLATE) | Template di PR e issue |
| [scripts/check_project_constraints.py](../scripts/check_project_constraints.py) | Controlli automatici dei vincoli di CLAUDE.md |
| [src-tauri/deny.toml](../src-tauri/deny.toml) | Policy delle licenze Rust (cargo-deny) |
| [osv-scanner.toml](../osv-scanner.toml) (npm), [src-tauri/osv-scanner.toml](../src-tauri/osv-scanner.toml) (Rust) | Avvisi di OSV-Scanner accettati, ognuno con motivo e scadenza (`ignoreUntil`): alla scadenza tornano segnalati e vanno riesaminati |
| [.gitleaks.toml](../.gitleaks.toml), [_typos.toml](../_typos.toml) | Configurazione di gitleaks e typos |

## Job della CI

| Job (nome del check) | Cosa fa | Obbligatorio |
|----------------------|---------|--------------|
| `UI Lint, Test and Build` | ESLint, Vitest, `tsc` e build Vite, con submodule | Sì |
| `Rust Shell (Linux)` | `cargo fmt --check`, `clippy -D warnings`, `cargo test` | Sì |
| `Rust Shell (Windows)` | `cargo check` su Windows | Sì |
| `Rust Shell (macOS)` | `cargo check` e `cargo test` su macOS | Sì (nuovo: da aggiungere al ruleset esistente) |
| `Project Constraints` | Vendor in sola lettura, pi fissato con sha256 e senza `pi update`, `PI_OFFLINE`, nessun segreto tracciato, nessuna dipendenza vietata | Sì |
| `Dependency Licenses` | cargo-deny su licenze, ban e sorgenti dei crate | Sì |
| `Security Vulnerability Scanning` | gitleaks CLI con versione e sha256 fissati (segreti) e Trivy (vulnerabilità HIGH/CRITICAL) | Sì |
| `Workflow Lint`, `Typos Check` | Qualità dei workflow e ortografia dei file in inglese | Consigliato |
| `Semantic PR Title` | Titolo PR in Conventional Commits | Consigliato |
| `OSV-Scanner PR` | Nuove vulnerabilità introdotte dalla PR | Consigliato |

Differenze rispetto ad AION Agents: niente backend Python né immagini Docker da costruire, quindi al loro posto ci sono
la shell Rust (Linux, Windows e macOS), il controllo dei vincoli e quello delle licenze. CodeQL, OpenSSF Scorecard,
release-please e `security-insights.yml` non sono ancora attivi. Il repository è **pubblico**, quindi CodeQL e le altre
funzioni di sicurezza gratuite per i repository pubblici si possono attivare senza GitHub Advanced Security: sono da
valutare, non fanno parte della pipeline di rilascio attuale (vedi sotto e [rilascio.md](rilascio.md)).

## Rilascio degli installer

Il workflow `release.yml` non fa parte dei check delle PR: parte da un tag `v*` (o a mano da Actions), costruisce in modo nativo
i sei installer (Windows x64 e ARM64, macOS arm64 e x64, Linux x64 e ARM64) e crea una **bozza** di GitHub Release, che una
persona controlla e pubblica. Non pubblica mai da solo. Ha un solo job con permesso di scrittura (`contents: write`), e le azioni
di terze parti sono fissate per SHA come in `ci.yml` (lo verifica `check_project_constraints.py`).
Procedura, segreti e prove ancora da fare: [rilascio.md](rilascio.md).

## Come riprodurre la CI in locale

Elenco dei comandi in [CONTRIBUTING.md](../CONTRIBUTING.md#controlli-in-locale-gli-stessi-della-ci).

## Regole di merge

Applicate dal ruleset descritto in [BRANCH_PROTECTION.md](../.github/BRANCH_PROTECTION.md):

- niente push diretti né force push sul branch predefinito
- PR con CI verde, branch aggiornato, una approvazione (anche `asa-core`), conversazioni risolte
- merge in squash: il titolo della PR (Conventional Commits) diventa il commit

## Secret e configurazione da fare una tantum

| Cosa | Dove | Note |
|------|------|------|
| Team `asa-core` | Organizzazione GitHub | Necessario per CODEOWNERS |
| Ruleset del branch | Settings → Rules | Dopo la prima run verde, vedi BRANCH_PROTECTION.md (aggiungi anche `Rust Shell (macOS)` se il ruleset è già stato creato) |
| Dependabot alerts | Settings → Security | Attivali per gli avvisi sulle dipendenze |
| Segreti degli aggiornamenti (`TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) | Settings → Secrets and variables → Actions | Obbligatori per `release.yml`; senza, il rilascio si ferma subito. Vedi [rilascio.md](rilascio.md) |
| Segreti di firma Apple e Azure | Stesso posto | Facoltativi: senza, gli installer escono non firmati ([rilascio.md](rilascio.md#firma-del-codice-passo-7-non-ancora-attiva)) |

## Quando si cambia la CI

- Il nome di un job è il nome del check obbligatorio: se lo cambi, aggiorna il ruleset e [BRANCH_PROTECTION.md](../.github/BRANCH_PROTECTION.md).
- Le azioni di terze parti si fissano per **SHA** con il numero di versione in commento (rischio di supply chain). Dependabot le aggiorna.
- Cambiare `pi/version.json`, `deny.toml`, `check_project_constraints.py` o `.github/` richiede la review di `asa-core`.
- Prova i workflow con `actionlint` in locale prima del push.
