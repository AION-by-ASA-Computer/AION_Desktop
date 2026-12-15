# CI, regole delle PR e contribuzione

Come funziona la integrazione continua di AION Desktop e come si lega alle regole di contribuzione.
È la versione desktop di quanto già in uso su AION Agents; per la guida pratica vedi [CONTRIBUTING.md](../CONTRIBUTING.md).

## Mappa dei file

| File | Scopo |
|------|-------|
| [.github/workflows/ci.yml](../.github/workflows/ci.yml) | Pipeline principale: UI, shell Rust, vincoli, licenze, sicurezza |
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
| [.gitleaks.toml](../.gitleaks.toml), [_typos.toml](../_typos.toml) | Configurazione di gitleaks e typos |

## Job della CI

| Job (nome del check) | Cosa fa | Obbligatorio |
|----------------------|---------|--------------|
| `UI Lint, Test and Build` | ESLint, Vitest, `tsc` e build Vite, con submodule | Sì |
| `Rust Shell (Linux)` | `cargo fmt --check`, `clippy -D warnings`, `cargo test` | Sì |
| `Rust Shell (Windows)` | `cargo check` su Windows | Sì |
| `Project Constraints` | Vendor in sola lettura, pi fissato con sha256 e senza `pi update`, `PI_OFFLINE`, nessun segreto tracciato, nessuna dipendenza vietata | Sì |
| `Dependency Licenses` | cargo-deny su licenze, ban e sorgenti dei crate | Sì |
| `Security Vulnerability Scanning` | gitleaks (segreti) e Trivy (vulnerabilità HIGH/CRITICAL) | Sì |
| `Workflow Lint`, `Typos Check` | Qualità dei workflow e ortografia dei file in inglese | Consigliato |
| `Semantic PR Title` | Titolo PR in Conventional Commits | Consigliato |
| `OSV-Scanner PR` | Nuove vulnerabilità introdotte dalla PR | Consigliato |

Differenze rispetto ad AION Agents: niente backend Python né immagini Docker da costruire, quindi al loro posto ci sono
la shell Rust (Linux e Windows), il controllo dei vincoli e quello delle licenze. CodeQL, OpenSSF Scorecard,
release-please e `security-insights.yml` non sono attivi: pensati per un repository pubblico (CodeQL su repository privato
richiede GitHub Advanced Security). Si valutano quando si definisce la pipeline di release e firma
(vedi la sezione Installer di [architettura.md](architettura.md)).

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
| Secret `GITLEAKS_LICENSE` | Settings → Secrets and variables → Actions | Obbligatorio per gitleaks nelle organizzazioni |
| Team `asa-core` | Organizzazione GitHub | Necessario per CODEOWNERS |
| Ruleset del branch | Settings → Rules | Dopo la prima run verde, vedi BRANCH_PROTECTION.md |
| Dependabot alerts | Settings → Security | Attivali per gli avvisi sulle dipendenze |

## Quando si cambia la CI

- Il nome di un job è il nome del check obbligatorio: se lo cambi, aggiorna il ruleset e [BRANCH_PROTECTION.md](../.github/BRANCH_PROTECTION.md).
- Le azioni di terze parti si fissano per **SHA** con il numero di versione in commento (rischio di supply chain). Dependabot le aggiorna.
- Cambiare `pi/version.json`, `deny.toml`, `check_project_constraints.py` o `.github/` richiede la review di `asa-core`.
- Prova i workflow con `actionlint` in locale prima del push.
