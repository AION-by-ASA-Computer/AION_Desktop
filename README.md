# AION Agents Desktop
# AION Desktop

App desktop (Windows, macOS e Linux) che fa girare un assistente AION in locale, senza server.
Shell **Tauri 2** in Rust, **pi** come unico backend (`pi --mode rpc`) e UI **React + Vite** costruita con i componenti di chat-ui di AION_Agents.

Architettura completa: [docs/architettura.md](docs/architettura.md).

Il repository è **pubblico**. Gli installer e gli aggiornamenti si pubblicano nelle sue
[GitHub Releases](https://github.com/AION-by-ASA-Computer/AION_Desktop/releases); come si pubblica una versione e
come si installa una build non ancora firmata: [docs/rilascio.md](docs/rilascio.md).

## Struttura

```
vendor/aion-agent/   AION_Agents come submodule, fissato al commit 9edec8a di main, tag v2.0.0 (solo lettura)
ui/                  app React + Vite (shims, backend, screens)
pi/                  version.json, mcp.json, estensioni e skill di AION
python/              server MCP aion_extract e ambiente di fine-tuning
src-tauri/           shell Rust
build/               packaging e firma
patches/             patch di ultima risorsa
docs/                documentazione del progetto
.github/workflows/   CI e rilascio (GitHub Actions)
```

## Prerequisiti

- Node.js 22 (`.nvmrc`) e pnpm
- Rust stable (`rust-toolchain.toml`) via rustup
- uv

## Primo clone

```bash
git clone --recurse-submodules https://github.com/AION-by-ASA-Computer/AION_Desktop.git
```

Se il repo è già clonato: `git submodule update --init`.

## Contribuire

Regole delle PR, controlli in locale e convenzioni sui commit: [CONTRIBUTING.md](CONTRIBUTING.md).
CI e regole del branch: [docs/ci.md](docs/ci.md) e [.github/BRANCH_PROTECTION.md](.github/BRANCH_PROTECTION.md).
Vulnerabilità: [SECURITY.md](SECURITY.md).
