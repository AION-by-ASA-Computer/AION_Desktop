# build

Packaging scripts: sidecar download (pi, uv), installers (NSIS/dmg/AppImage/deb) and code signing.

How to publish a version, install an unsigned build, what is still unverified and how to turn signing on
(Italian, like the other project docs): [`docs/rilascio.md`](../docs/rilascio.md). This file holds the technical
reasons behind each setting. The repository is public; installers and updates are served from its GitHub Releases.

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
| `macOS.signingIdentity` | `-` | Ad-hoc signature: Apple Silicon refuses to run completely unsigned code. Replaced by a real identity at signing time (see `release.yml` and the signing section of `docs/rilascio.md`). |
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
| `collect-installers.mjs` | Renames installers and updater payloads (with their `.sig`) to `AION-Agents-Desktop_<version>_<target>.<ext>` (no spaces: GitHub turns spaces into dots, which would break checksums) and writes SHA-256 sums; `--merge` verifies that all six platforms are present. |
| `check-updater-config.mjs` | Fails early (before any compilation) when the updater is not ready: placeholder public key, wrong endpoint, `createUpdaterArtifacts` off, or an empty `TAURI_SIGNING_PRIVATE_KEY`. |
| `make-latest-json.mjs` | Writes `latest.json` (see "Updates") from the collected payloads and their `.sig` files; fails on a missing platform, payload or malformed signature. |
| `smoke-test-bundle.mjs` | Opens the finished installer (mount the DMG, unpack the deb/AppImage, silently install the NSIS setup) and runs `pi --version` and `uv --version` from inside it with `PI_OFFLINE=1`. |

All of them are dependency-free Node scripts with tests in `build/*.test.mjs` (`pnpm test:sidecars`).
To try the whole chain on a Mac without CI (the cargo target dir must not live in a cloud-synced
folder such as iCloud Desktop: `codesign` rejects the Finder metadata those add):

A release build also needs the updater signing key (see "Updates"); for a local try use a throw-away
key, never the real one: `pnpm tauri signer generate -w /tmp/aion-test.key`, then pass its public key
through an extra `--config` file kept outside the repository and `TAURI_SIGNING_PRIVATE_KEY_PATH`.

```bash
node build/fetch-sidecars.mjs
CARGO_TARGET_DIR=/tmp/aion-target pnpm tauri build --config src-tauri/tauri.release.conf.json --bundles app,dmg
CARGO_TARGET_DIR=/tmp/aion-target node build/smoke-test-bundle.mjs --target aarch64-apple-darwin
```

## Updates (in-app updater)

Installed apps check `https://github.com/AION-by-ASA-Computer/AION_Desktop/releases/latest/download/latest.json`
(shortly after start and on demand from Settings), tell the user that a newer version exists and, **only
when the user clicks "Install and restart" and no agent turn is running**, download it, verify its
signature, stop pi and the other child processes, replace the app and restart it. Code: `src-tauri/src/updater.rs`
(rules and commands), `ui/src/shell/UpdateNotice.tsx` and `ui/src/screens/Settings.tsx` (UI).

### The signing key (one-time manual setup)

Updates are signed with a minisign key pair of their own: free, unrelated to the Apple/Microsoft
certificates. The app refuses any update not signed by the key whose PUBLIC half is inside it.

1. `pnpm tauri signer generate -w ~/.tauri/aion-updater.key` (choose a password).
2. Paste the content of `~/.tauri/aion-updater.key.pub` into `plugins.updater.pubkey` of
   `src-tauri/tauri.release.conf.json` (it replaces `REPLACE_WITH_MINISIGN_PUBLIC_KEY`) and commit it.
3. Add the repository secrets `TAURI_SIGNING_PRIVATE_KEY` (content of `aion-updater.key`) and
   `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Keep a safe copy of the private key and the password. **If they are lost, no installed app can
   ever be updated** (the next version must then be installed by hand); if they leak, anyone can sign
   an update for every installation.

Until step 2 and 3 are done, `release.yml` stops at "Check the updater configuration", and a build
with the placeholder key reports `disabled` from `update_check`.

### How the pieces fit

| Piece | Where | Note |
| --- | --- | --- |
| `plugins.updater`, `bundle.createUpdaterArtifacts` | `tauri.release.conf.json` only | In the dev config `createUpdaterArtifacts` would make every dev build demand the private key, and the plugin would need a key. `scripts/check_project_constraints.py` enforces it. Without the section the shell does not register the plugin and `update_check` answers `disabled`. |
| Updater payloads | NSIS `-setup.exe` (Windows), `.app.tar.gz` (macOS), AppImage (Linux) | Each with a `.sig` next to it. The DMG and the `.deb` are not used by the updater. |
| `latest.json` | written by the publishing job, attached to the draft | Platform keys `windows-x86_64`, `windows-aarch64`, `darwin-aarch64`, `darwin-x86_64`, `linux-x86_64`, `linux-aarch64`. URLs point at the renamed assets. Its `notes` are a one-liner; edit the file in the draft before publishing if you want longer in-app notes. |
| Capability | none | `capabilities/default.json` deliberately has no `updater:*` permission: the WebView can only use the shell's `update_check` / `update_install`, which refuse to install during a turn. |
| Restart | `AppHandle::restart()` on macOS/Linux; the NSIS installer on Windows | `tauri-plugin-process` is not needed. |

### Rules and limits

- **Pre-releases are invisible to the updater**: `releases/latest` ignores them. Publish alpha builds as
  normal `0.x` releases.
- A release is only offered once it is **published**; the draft created by the workflow is not.
- **`.deb` installs are not updated in place** (the package manager owns the files). The app still
  announces the new version but asks the user to reinstall the package.
- The installed version must be lower than `latest.json`'s `version` (semver) to be offered.
- Every release must be built with the same key pair; changing the public key needs a transition
  release signed with the old key that already contains the new public key.
