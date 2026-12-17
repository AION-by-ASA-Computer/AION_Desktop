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
