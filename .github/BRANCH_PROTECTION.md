# Regole del branch predefinito (`master`)

Repository: **[AION-by-ASA-Computer/AION_Desktop](https://github.com/AION-by-ASA-Computer/AION_Desktop)** (pubblico).

Questa guida usa i **repository ruleset** di GitHub (Settings → **Rules** → **Rulesets**), non le vecchie
*Branch protection rules*. È la stessa policy di AION Agents, adattata al desktop. La CI gira su runner
GitHub-hosted (`ubuntu-latest`, `windows-latest` e `macos-15`), vedi [workflows/ci.yml](workflows/ci.yml).

> Il branch predefinito oggi è `master`. Se verrà rinominato in `main`, aggiorna il target del ruleset:
> i workflow sono già attivi su entrambi.

## Prerequisiti

1. **Una run di CI verde sul branch predefinito**: i check obbligatori compaiono nell'interfaccia solo dopo che
   GitHub ha visto almeno una volta i nomi dei job.
2. Nessun secret richiesto per gitleaks: la CI usa il CLI MIT con versione e sha256 fissati (la action ufficiale
   richiede una licenza a pagamento nelle organizzazioni).
3. **Team `asa-core`** esistente nell'organizzazione, con accesso in scrittura al repository (serve a `CODEOWNERS`).
4. Accesso **admin** al repository.
5. Il submodule `vendor/aion-agent` punta a un repository pubblico, quindi il checkout con `submodules: true`
   funziona con il `GITHUB_TOKEN` di default: nessun token aggiuntivo (anche questo repository è pubblico).

Se esiste una vecchia regola in Settings → Branches, eliminala dopo aver attivato il ruleset.

## Ruleset `Protect default branch`

| Campo | Valore |
|-------|--------|
| Enforcement status | **Active** |
| Target branches | **Include default branch** |
| Bypass list | **Repository admin**, modalità **For pull requests only** |

La bypass list *For pull requests only* è necessaria con **Restrict updates** attivo: senza, anche una PR
approvata e verde fallisce con *Cannot update this protected ref*. Non permette push diretti.

### Regole da attivare

| Regola | Valore |
|--------|--------|
| Restrict deletions | On |
| Restrict updates | On |
| Block force pushes | On |
| Require a pull request before merging | On |
| Required approvals | **1** (portalo a 2 quando il team cresce, come in Agents) |
| Require review from Code Owners | On |
| Dismiss stale approvals when new commits are pushed | On |
| Require approval of the most recent reviewable push | On |
| Require conversation resolution before merging | On |
| Allowed merge methods | **Squash** (il titolo della PR diventa il messaggio di commit) |
| Require status checks to pass | On, con **Require branches to be up to date before merging** |

### Check di stato obbligatori

I nomi sono i `name:` dei job (non gli id), definiti in [workflows/ci.yml](workflows/ci.yml):

| Check obbligatorio | Cosa verifica |
|--------------------|---------------|
| `UI Lint, Test and Build` | ESLint, Vitest, `tsc` e build Vite della UI |
| `Rust Shell (Linux)` | `cargo fmt`, `clippy -D warnings`, `cargo test` |
| `Rust Shell (Windows)` | `cargo check` su Windows (target principale) |
| `Rust Shell (macOS)` | `cargo check` e test su macOS (Keychain, percorsi e processi specifici del sistema). **Nuovo**: va aggiunto al ruleset già esistente |
| `Project Constraints` | Vincoli di CLAUDE.md (`scripts/check_project_constraints.py`) |
| `Dependency Licenses` | `cargo-deny`: licenze compatibili con un prodotto chiuso |
| `Security Vulnerability Scanning` | gitleaks e Trivy |

Check **consigliati** da aggiungere dopo la prima run verde (non bloccano il primo giorno):

| Check | Workflow |
|-------|----------|
| `Workflow Lint`, `Typos Check` | [governance.yml](workflows/governance.yml) |
| `Semantic PR Title` | [pull-request.yml](workflows/pull-request.yml) |
| `OSV-Scanner PR` | [osv-scanner.yml](workflows/osv-scanner.yml) |

`Source`: lascia **Any source**.

## Creazione via API (alternativa all'interfaccia)

Dopo almeno una run verde:

```bash
gh api --method POST repos/AION-by-ASA-Computer/AION_Desktop/rulesets --input - <<'JSON'
{
  "name": "Protect default branch",
  "target": "branch",
  "enforcement": "active",
  "conditions": { "ref_name": { "include": ["~DEFAULT_BRANCH"], "exclude": [] } },
  "bypass_actors": [
    { "actor_id": 5, "actor_type": "RepositoryRole", "bypass_mode": "pull_request" }
  ],
  "rules": [
    { "type": "deletion" },
    { "type": "update" },
    { "type": "non_fast_forward" },
    { "type": "pull_request", "parameters": {
        "required_approving_review_count": 1,
        "dismiss_stale_reviews_on_push": true,
        "require_code_owner_review": true,
        "require_last_push_approval": true,
        "required_review_thread_resolution": true,
        "allowed_merge_methods": ["squash"]
    } },
    { "type": "required_status_checks", "parameters": {
        "strict_required_status_checks_policy": true,
        "required_status_checks": [
          { "context": "UI Lint, Test and Build" },
          { "context": "Rust Shell (Linux)" },
          { "context": "Rust Shell (Windows)" },
          { "context": "Rust Shell (macOS)" },
          { "context": "Project Constraints" },
          { "context": "Dependency Licenses" },
          { "context": "Security Vulnerability Scanning" }
        ]
    } }
  ]
}
JSON
```

`actor_id: 5` è il ruolo *Repository admin*. Se la chiamata risponde `422`, crea il ruleset una volta dall'interfaccia
per verificare i nomi dei check. Elenco dei ruleset esistenti: `gh api repos/AION-by-ASA-Computer/AION_Desktop/rulesets`.

## Flusso di chi contribuisce

Vedi [CONTRIBUTING.md](../CONTRIBUTING.md). In sintesi: branch dal predefinito, PR, CI verde, una approvazione
(inclusa `asa-core`), conversazioni risolte, merge in squash. Push diretti e force push sono bloccati.

## Risoluzione dei problemi

| Sintomo | Cosa controllare |
|---------|------------------|
| Un check non compare nel ruleset | Fai girare la CI con successo sul branch predefinito; usa il `name` esatto del job |
| `Security Vulnerability Scanning` fallisce su gitleaks | Un segreto è nella storia git: ruotalo, poi vedi l'output (già oscurato) per il file e il commit |
| `UI Lint, Test and Build` fallisce al checkout | Il submodule non è raggiungibile: controlla `.gitmodules` e che AION_Agents sia pubblico |
| `Dependency Licenses` segnala una licenza | Verifica che sia compatibile con un prodotto chiuso, poi aggiungila a `src-tauri/deny.toml` con una nota nella PR; mai GPL/AGPL |
| Merge bloccato con CI verde | Branch non aggiornato (*Update branch*), manca l'approvazione (un commento non è un'approvazione) |
| `Cannot update this protected ref` | **Restrict updates** attivo con bypass list vuota: aggiungi *Repository admin* → *For pull requests only* |
