## Riepilogo

<!-- Cosa cambia e perché? Collega le issue (es. "Closes #12"). -->

## Tipo di modifica

- [ ] Bug fix
- [ ] Nuova funzione
- [ ] Documentazione
- [ ] CI / tooling
- [ ] Refactor senza cambi di comportamento
- [ ] Breaking change (descrivila in Note)

## Area toccata

- [ ] Shell Rust (`src-tauri/`)
- [ ] UI (`ui/`)
- [ ] Estensioni / skill / config di pi (`pi/`)
- [ ] Python (`python/`)
- [ ] Build e packaging (`build/`)
- [ ] Documentazione (`docs/`)

## Piano di test

<!-- Gli stessi controlli della CI, da eseguire in locale prima del push. Spunta quelli pertinenti. -->

- [ ] `pnpm --filter ui lint`
- [ ] `pnpm --filter ui test`
- [ ] `pnpm --filter ui build`
- [ ] `cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check`
- [ ] `cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets -- -D warnings`
- [ ] `cargo test --manifest-path src-tauri/Cargo.toml`
- [ ] `python3 scripts/check_project_constraints.py`
- [ ] Prova manuale nell'app (`pnpm tauri dev`), descrivi cosa hai provato:

## Vincoli di progetto (CLAUDE.md)

- [ ] `vendor/aion-agent` non è modificato (solo lettura; al massimo si cambia il tag fissato, con motivazione)
- [ ] pi non è modificato né aggiornato (`pi update` mai usato); ogni avvio di pi imposta `PI_OFFLINE=1`
- [ ] Nessun segreto, chiave API o token in file, `auth.json` o WebView (solo portachiavi del sistema)
- [ ] Nessuna nuova dipendenza con licenza incompatibile con un prodotto chiuso (no AGPL; no poppler, `config_proprietary/`, Unsloth `studio/`; pymupdf4llm/pymupdf solo fissati e solo per l'estrattore PDF, mai `pymupdf_layout`)
- [ ] Nessun backend Python di AION: le funzioni locali sono estensioni pi o codice Rust
- [ ] Nulla di AION Desktop (codice, PR, piani, segreti) è stato scritto nel repository pubblico AION_Agents
- [ ] Il codice nuovo o modificato ha commenti e docstring come richiesto da CLAUDE.md

## Note

<!-- Breaking change, migrazioni, follow-up. Screenshot se tocchi la UI. -->
