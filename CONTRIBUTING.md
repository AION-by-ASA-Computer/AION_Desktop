# Contribuire ad AION Desktop

Questo repository è **pubblico**: `https://github.com/AION-by-ASA-Computer/AION_Desktop`.
Per questo nessun segreto, piano riservato o dato di un cliente va mai scritto in un commit, in una PR o in una issue.
Segui le stesse regole di AION Agents, adattate al desktop (Tauri + pi + React).

Prima di iniziare leggi [CLAUDE.md](CLAUDE.md) (vincoli di progetto e regola dei commenti) e
[docs/architettura.md](docs/architettura.md).

## Prerequisiti

- Git con submodule
- Node.js 22 (`.nvmrc`) e pnpm (versione indicata in `packageManager` di `package.json`)
- Rust stable (`rust-toolchain.toml`) via rustup, più le [dipendenze di Tauri](https://tauri.app/start/prerequisites/) del tuo sistema
- uv (per gli strumenti Python)

## Setup locale

```bash
git clone --recurse-submodules https://github.com/AION-by-ASA-Computer/AION_Desktop.git
cd AION_Desktop
pnpm install
```

Se il repository è già clonato: `git submodule update --init`.

Avvio in sviluppo:

```bash
pnpm tauri dev          # shell Tauri + UI
pnpm --filter ui dev    # solo UI nel browser (porta 5173)
```

**macOS, progetto sulla Scrivania:** macOS protegge questa cartella e rifiuta le notifiche di un'app compilata lì dentro,
senza errori visibili. Per riceverle in sviluppo compila fuori (il primo avvio ricompila tutto):

```bash
CARGO_TARGET_DIR="$HOME/.cache/aion-target" pnpm tauri dev
```

Le notifiche appaiono a nome del Terminale: se macOS chiede il permesso, va concesso.

## Branch e pull request

1. **Parti dal branch predefinito** (`master`) aggiornato. Nome descrittivo con prefisso: `feat/profili-editor`, `fix/pi-restart`, `docs/ci`.
2. **Una PR, un cambiamento logico.** Niente refactor non richiesti nella stessa PR.
3. **Esegui i controlli in locale** prima del push (sezione sotto).
4. **Compila il template della PR**: riepilogo, piano di test, checklist dei vincoli.
5. **Il titolo della PR segue i Conventional Commits** (lo verifica la CI, vedi sotto).
6. Servono: **CI verde**, **almeno una approvazione** (incluso il team `asa-core` via CODEOWNERS), **conversazioni risolte**.
7. Il merge è **squash**: il titolo della PR diventa il messaggio di commit. Push diretti e force push sul branch predefinito sono bloccati
   ([regole](.github/BRANCH_PROTECTION.md)).

### Cosa non facciamo passare

- Modifiche dentro `vendor/aion-agent` (solo lettura; si cambia solo il tag fissato, con motivazione)
- Modifiche a pi, o `pi update` (si configura solo con estensioni, skill e MCP)
- Segreti, chiavi API, token, `.env` o `auth.json` nei file o nella WebView (solo portachiavi del sistema)
- Dipendenze con licenza incompatibile con un prodotto chiuso (AGPL, poppler, `config_proprietary/`, Unsloth `studio/`).
  Unica eccezione, per decisione di progetto perché il repository è pubblico: `pymupdf4llm==0.3.4` e `pymupdf==1.28.2`
  (AGPL-3.0) **solo** per l'estrattore dei PDF caricati in chat (`python/aion_extract/`, `src-tauri/src/extract.rs`),
  scaricati da uv al primo uso e mai inclusi nell'app né in un manifest. Mai `pymupdf_layout`.
  Dettagli e decisione aperta sulla licenza: [docs/architettura.md](docs/architettura.md#decisione-aperta-licenza-del-progetto-e-pymupdf)
- Un backend Python di AION nel desktop
- Qualsiasi cosa di AION Desktop scritta nel repository pubblico AION_Agents
- Codice senza i commenti richiesti da CLAUDE.md

## Titoli di PR e commit

Usiamo i [Conventional Commits](https://www.conventionalcommits.org/): `tipo(scope opzionale): descrizione in minuscolo`.

| Tipo | Uso |
|------|-----|
| `feat` | Nuova funzione |
| `fix` | Correzione di bug |
| `docs` | Solo documentazione |
| `refactor` | Ristrutturazione senza cambi di comportamento |
| `perf` | Miglioramento delle prestazioni |
| `test` | Aggiunta o modifica di test |
| `build` | Build, packaging, dipendenze |
| `ci` | Workflow e tooling di CI |
| `chore` | Manutenzione varia |
| `revert` | Annullamento di un commit |

Scope consigliati: `shell`, `ui`, `pi`, `python`, `build`, `docs`, `ci`. Per un breaking change usa `feat!:` e descrivilo nella PR.

Esempi: `feat(ui): aggiunge l'editor dei profili`, `fix(shell): riavvia pi dopo un crash`, `ci: aggiunge cargo-deny`.

## Controlli in locale (gli stessi della CI)

```bash
# UI
pnpm --filter ui lint
pnpm --filter ui test
pnpm --filter ui build

# Shell Rust
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml

# Vincoli di progetto (vendor, pi, segreti, licenze)
python3 scripts/check_project_constraints.py

# Licenze Rust (opzionale in locale: cargo install cargo-deny)
cargo deny --manifest-path src-tauri/Cargo.toml check licenses bans sources
```

Aggiungi o aggiorna i test quando cambi un comportamento. Ogni test dichiara quale scenario copre (CLAUDE.md).

## Commenti nel codice

È un requisito, non un consiglio: file, funzioni, componenti ed endpoint hanno un'intestazione o una docstring che spiega
**scopo e perché**; i blocchi non banali spiegano l'intento; i commenti sono in inglese e vanno aggiornati con il codice.
Dettagli in [CLAUDE.md](CLAUDE.md).

## CI e sicurezza

Ogni PR esegue la CI descritta in [docs/ci.md](docs/ci.md): lint, test e build di UI e shell, controllo dei vincoli,
licenze delle dipendenze, scansione di segreti e vulnerabilità. Dependabot apre PR settimanali di aggiornamento.

## Sicurezza

Non aprire issue pubbliche o PR per vulnerabilità: vedi [SECURITY.md](SECURITY.md).

## Domande

Apri una issue con l'etichetta `question` o scrivi nel canale del team.
