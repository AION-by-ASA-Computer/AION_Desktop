# .github/workflows

CI e rilascio (repository pubblico): build, test, controllo dei vincoli, scanner delle licenze e delle vulnerabilità.

| Workflow | Scopo |
| --- | --- |
| `ci.yml` | Pipeline principale di ogni PR (UI, shell Rust su Linux, Windows e macOS, vincoli, licenze, sicurezza) |
| `release.yml` | Su tag `v*` o avvio manuale: compila i sei installer e crea una **bozza** di GitHub Release. Vedi [docs/rilascio.md](../../docs/rilascio.md) |
| `governance.yml`, `pull-request.yml`, `osv-scanner.yml`, `stale.yml` | Qualità dei workflow e dell'ortografia, titolo delle PR, vulnerabilità, issue inattive |

Spiegazione completa: [docs/ci.md](../../docs/ci.md).
