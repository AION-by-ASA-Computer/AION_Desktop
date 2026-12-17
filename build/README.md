# build

Packaging scripts: sidecar download (pi, uv), installers (NSIS/dmg/AppImage/deb) and code signing.

## Sidecars (`fetch-sidecars.mjs`)

A release bundle carries its own copy of two official binaries:

| Sidecar | Pinned in | Staged at | Bundled as |
| --- | --- | --- | --- |
| pi | `pi/version.json` | `build/stage/pi/` | `<resources>/pi/` |
| uv | `build/uv-version.json` | `build/stage/uv/` | `<resources>/uv/` |

```bash
node build/fetch-sidecars.mjs --target aarch64-apple-darwin   # stage pi + uv for one target
pnpm setup:pi                                                 # dev: fill pi/bin/pi/ for the host
pnpm build:release                                            # stage for the host, then tauri build
pnpm test:sidecars                                            # tests of the script (no network)
```

Supported targets: `aarch64|x86_64-apple-darwin`, `aarch64|x86_64-unknown-linux-gnu`,
`aarch64|x86_64-pc-windows-msvc`. Every archive is checked against the size and SHA-256 in its
manifest **before** it is extracted. To upgrade uv, copy the new hashes from the official release
assets (`<file>.sha256`) and verify them yourself; never edit them by guesswork.

The resources are declared in `src-tauri/tauri.release.conf.json` (merged with `--config`), not in
`tauri.conf.json`: `tauri-build` requires declared resources to exist, which would break `cargo check`.

## Installer configuration (`src-tauri/tauri.release.conf.json`)

JSON cannot carry comments, so the reasons for each choice are written here.

| Setting | Value | Why |
| --- | --- | --- |
| `bundle.targets` | `nsis`, `dmg`, `app`, `appimage`, `deb` | One installer format per OS; the release workflow always passes an explicit `--bundles` list for the runner's OS. `app` is also needed for the DMG and (later) the updater archive. |
| `windows.nsis.installMode` | `currentUser` | Installs under the user's profile: no administrator rights, no UAC prompt, and the same user can later update in place. |
| `windows.nsis.languages` | Italian, English | The two supported UI languages; the installer shows a language selector. |
| `windows.webviewInstallMode` | `embedBootstrapper` | The small WebView2 bootstrapper is embedded, so a machine without WebView2 still installs offline-first, without a separate download page. |
| `macOS.minimumSystemVersion` | `13.0` | Read from the shipped binaries (`otool -l`, `minos`): pi (Bun) requires macOS 13.0 on both architectures, uv 11.0, the app's own binary 13.0. An older floor would install and then fail at launch. |
| `macOS.signingIdentity` | `-` | Ad-hoc signature: Apple Silicon refuses to run completely unsigned code. Replaced by a real identity at signing time (see `release.yml`, "Passo 7" of the installer plan). |
| `resources` | `pi/`, `uv/`, `THIRD_PARTY_NOTICES.txt` | The sidecars and the license notices that must travel with the product. |

`src-tauri/entitlements.plist` is **not** referenced by the Tauri config: macOS entitlements apply
per executable and are not inherited by child processes, and the app itself needs none. The file is
used by the signing step of `release.yml` to sign **pi** (the Bun executable). It contains only
`com.apple.security.cs.allow-jit`; the reasoning and the measurements behind it are in the file.

## Third-party notices (`gen-third-party-notices.mjs`)

`THIRD_PARTY_NOTICES` (repository root, shipped as `THIRD_PARTY_NOTICES.txt` inside the app) is
generated, never edited by hand:

```bash
node build/gen-third-party-notices.mjs           # regenerate (needs network once: cargo fetch)
node build/gen-third-party-notices.mjs --check   # fail if the committed file is stale
```

Rust crates come from `cargo metadata` for **all six** release targets (so Windows-only crates are
included), npm packages from `pnpm licenses` (production dependencies of `ui` only), and pi, uv and
the AION_Agents components from the texts committed in `build/licenses/` (provenance in its README).
The script fails when it meets a license outside the allow-list (the same permissive list as
`deny.toml`), so copyleft can never slip in silently; MPL-2.0 and OFL-1.1 are allowed but called out
in the output. Re-run it whenever `Cargo.lock`, `pnpm-lock.yaml` or a pinned sidecar changes.

## Release scripts (used by `.github/workflows/release.yml`)

| Script | Purpose |
| --- | --- |
| `check-release-version.mjs` | Tag, `tauri.conf.json`, `Cargo.toml` and `Cargo.lock` must name the same version. |
| `collect-installers.mjs` | Renames installers to `AION-Agents-Desktop_<version>_<target>.<ext>` (no spaces: GitHub turns spaces into dots, which would break checksums) and writes SHA-256 sums; `--merge` verifies that all six platforms are present. |
| `smoke-test-bundle.mjs` | Opens the finished installer (mount the DMG, unpack the deb/AppImage, silently install the NSIS setup) and runs `pi --version` and `uv --version` from inside it with `PI_OFFLINE=1`. |

All three are dependency-free Node scripts with tests in `build/*.test.mjs` (`pnpm test:sidecars`).
To try the whole chain on a Mac without CI (the cargo target dir must not live in a cloud-synced
folder such as iCloud Desktop: `codesign` rejects the Finder metadata those add):

```bash
node build/fetch-sidecars.mjs
CARGO_TARGET_DIR=/tmp/aion-target pnpm tauri build --config src-tauri/tauri.release.conf.json --bundles app,dmg
CARGO_TARGET_DIR=/tmp/aion-target node build/smoke-test-bundle.mjs --target aarch64-apple-darwin
```
