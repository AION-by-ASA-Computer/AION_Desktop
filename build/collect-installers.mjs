#!/usr/bin/env node
/**
 * Collects the installers a Tauri build produced and prepares them for upload to a GitHub Release.
 *
 * Role: runs at the end of every matrix job of `.github/workflows/release.yml`. Tauri names its
 * output after the product ("AION Agents Desktop_0.1.0_x64-setup.exe"), with spaces and an
 * architecture spelling that differs per platform. Two reasons not to upload that as is:
 *   1. GitHub rewrites spaces in asset names to dots, so a checksum file written against the original
 *      name would no longer match the downloadable asset;
 *   2. the six builds must have unambiguous names when they sit together in one release.
 * So every installer is copied to `release-out/` as `AION-Agents-Desktop_<version>_<rust target>.<ext>`
 * (no spaces) and a `SHA256SUMS-<target>.txt` (sha256sum format) is written next to them. The release
 * job later merges the per-target sum files and re-verifies them with `sha256sum -c`.
 *
 * Only real installers are collected (NSIS setup, DMG, AppImage, deb). The bare `.app` that the macOS
 * build also leaves behind is an intermediate of the DMG, not something users download.
 *
 * In-app updates (`createUpdaterArtifacts`, see `build/README.md` "Updates") add a signed payload per
 * platform: the NSIS setup, the AppImage and, on macOS, `<name>.app.tar.gz` (the DMG cannot be used
 * by the updater). Each payload is collected together with its minisign `.sig` file, renamed in step
 * with it; `build/make-latest-json.mjs` later reads those `.sig` files to write `latest.json`.
 *
 * A second mode, `--merge <dir>`, is used by the publishing job after it downloaded the artifacts of
 * all six builds into one folder: it checks that EVERY expected installer is there (and nothing
 * unexpected), then merges the per-target sum files into one `SHA256SUMS.txt` and deletes them.
 *
 * Usage:
 *   node build/collect-installers.mjs --target <rust triple> [--bundle-dir <dir>] [--out <dir>]
 *     Prints the written file names, one per line, on stdout. Fails if an expected installer is
 *     missing (a silent half-empty release is worse than a red build).
 *   node build/collect-installers.mjs --merge <dir>
 *     Completeness check + SHA256SUMS.txt; any `SIGNING-<target>.txt` marker files written by the
 *     build jobs are allowed (the release notes read them) and left in place.
 */

import { createHash } from "node:crypto";
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readVersions } from "./check-release-version.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Where Tauri leaves the bundles: `<cargo target dir>/release/bundle`. CI uses the default
 * `src-tauri/target`; CARGO_TARGET_DIR is honoured for local builds kept outside a synced folder.
 */
export function defaultBundleDir() {
  return join(process.env.CARGO_TARGET_DIR ?? join(ROOT, "src-tauri", "target"), "release", "bundle");
}

/** Prefix of every released file; the product name without spaces. */
export const ASSET_PREFIX = "AION-Agents-Desktop";

/**
 * Installer kinds: the Tauri bundle sub-folder, the suffix Tauri gives the file, and the suffix of the
 * released asset. (The NSIS file keeps "-setup" so users recognise it as an installer.)
 */
export const KINDS = {
  nsis: { dir: "nsis", match: /-setup\.exe$/i, suffix: "-setup.exe" },
  dmg: { dir: "dmg", match: /\.dmg$/i, suffix: ".dmg" },
  // The macOS updater payload: the .app zipped by Tauri. Not meant for people, only for the updater.
  apptargz: { dir: "macos", match: /\.app\.tar\.gz$/i, suffix: ".app.tar.gz" },
  appimage: { dir: "appimage", match: /\.AppImage$/i, suffix: ".AppImage" },
  deb: { dir: "deb", match: /\.deb$/i, suffix: ".deb" },
};

/**
 * Kinds the in-app updater downloads, each shipped with a `<file>.sig` signature. The `.deb` and the
 * DMG are installed by hand, so they have none.
 */
export const UPDATER_KINDS = ["nsis", "apptargz", "appimage"];

/** Name of the signature file that accompanies a file (Tauri appends `.sig`). */
export function sigName(name) {
  return `${name}.sig`;
}

/** The six platforms of the release matrix, in the order they appear in release notes. */
export const ALL_TARGETS = [
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
  "aarch64-apple-darwin",
  "x86_64-apple-darwin",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
];

/** Installer kinds a given Rust target must produce (mirrors the `--bundles` of the workflow matrix). */
export function expectedKinds(target) {
  if (target.endsWith("-pc-windows-msvc")) return ["nsis"];
  if (target.endsWith("-apple-darwin")) return ["dmg", "apptargz"];
  if (target.endsWith("-unknown-linux-gnu")) return ["appimage", "deb"];
  throw new Error(`unsupported target "${target}"`);
}

/** Released file name: no spaces, version and target spelled out. */
export function assetName(version, target, kind) {
  return `${ASSET_PREFIX}_${version}_${target}${KINDS[kind].suffix}`;
}

/**
 * Finds the installer of one kind in a Tauri bundle directory.
 * @returns {string|null} absolute path, or null when absent; throws when several files match
 *   (an old build left in a reused target dir would otherwise be uploaded by mistake)
 */
export function findInstaller(bundleDir, kind) {
  const dir = join(bundleDir, KINDS[kind].dir);
  if (!existsSync(dir)) return null;
  const hits = readdirSync(dir).filter((f) => KINDS[kind].match.test(f));
  if (hits.length > 1) throw new Error(`several ${kind} installers in ${dir}: ${hits.join(", ")}`);
  return hits.length ? join(dir, hits[0]) : null;
}

/** SHA-256 of a file, streamed (installers are hundreds of MB). */
export function sha256File(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash("sha256");
    createReadStream(path)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolveHash(hash.digest("hex")));
  });
}

/** `sha256sum`-compatible text (`<hash>  <name>` per line, binary-mode marker omitted on purpose). */
export function renderSums(entries) {
  return entries.map(({ hash, name }) => `${hash}  ${name}\n`).join("");
}

/**
 * Every file name a complete release carries (installers, updater payloads and their signatures;
 * without the sum files and without `latest.json`, which the publishing job creates afterwards).
 */
export function allExpectedAssets(version) {
  return ALL_TARGETS.flatMap((target) =>
    expectedKinds(target).flatMap((kind) => {
      const name = assetName(version, target, kind);
      return UPDATER_KINDS.includes(kind) ? [name, sigName(name)] : [name];
    }),
  );
}

/**
 * Checks a folder holding the artifacts of all builds against the expected set.
 * @param {string[]} present file names found in the folder
 * @returns {string[]} problems: missing installers, per-target sums or unexpected files
 */
export function checkCompleteness(present, version) {
  const problems = [];
  const expected = new Set([...allExpectedAssets(version), ...ALL_TARGETS.map((t) => `SHA256SUMS-${t}.txt`)]);
  const allowed = (f) => expected.has(f) || /^SIGNING-[\w.-]+\.txt$/.test(f);
  for (const f of expected) if (!present.includes(f)) problems.push(`missing ${f}`);
  for (const f of present) if (!allowed(f)) problems.push(`unexpected file ${f}`);
  return problems;
}

/** `--merge`: completeness check, then one SHA256SUMS.txt replaces the per-target sum files. */
function mergeSums(dir) {
  const version = readVersions().tauri;
  const problems = checkCompleteness(readdirSync(dir), version);
  if (problems.length) throw new Error(`incomplete release set:\n  ${problems.join("\n  ")}`);
  const lines = [];
  for (const target of ALL_TARGETS) {
    const file = join(dir, `SHA256SUMS-${target}.txt`);
    lines.push(...readFileSync(file, "utf8").split("\n").filter(Boolean));
    rmSync(file);
  }
  // Sorted by file name so the merged file does not depend on download order.
  lines.sort((a, b) => a.slice(a.indexOf("  ") + 2).localeCompare(b.slice(b.indexOf("  ") + 2)));
  writeFileSync(join(dir, "SHA256SUMS.txt"), `${lines.join("\n")}\n`);
  console.log("SHA256SUMS.txt");
}

async function main() {
  const argv = process.argv.slice(2);
  const opts = { target: null, bundleDir: defaultBundleDir(), out: join(ROOT, "release-out") };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target") opts.target = argv[++i];
    else if (argv[i] === "--bundle-dir") opts.bundleDir = resolve(argv[++i]);
    else if (argv[i] === "--out") opts.out = resolve(argv[++i]);
    else if (argv[i] === "--merge") opts.merge = resolve(argv[++i]);
    else throw new Error(`unknown argument "${argv[i]}"`);
  }
  if (opts.merge) return mergeSums(opts.merge);
  if (!opts.target) throw new Error("--target <rust triple> is required");

  const version = readVersions().tauri;
  mkdirSync(opts.out, { recursive: true });

  const entries = [];
  for (const kind of expectedKinds(opts.target)) {
    const source = findInstaller(opts.bundleDir, kind);
    if (!source) throw new Error(`no ${kind} installer found in ${join(opts.bundleDir, KINDS[kind].dir)}`);
    const name = assetName(version, opts.target, kind);
    copyFileSync(source, join(opts.out, name));
    entries.push({ name, hash: await sha256File(join(opts.out, name)) });
    if (UPDATER_KINDS.includes(kind)) {
      // The signature is produced by `tauri build` (needs TAURI_SIGNING_PRIVATE_KEY); a missing one
      // means the release would carry an update nobody can verify, so fail instead of skipping it.
      const sig = `${source}.sig`;
      if (!existsSync(sig)) throw new Error(`no signature next to ${source} (was TAURI_SIGNING_PRIVATE_KEY set for the build?)`);
      copyFileSync(sig, join(opts.out, sigName(name)));
      entries.push({ name: sigName(name), hash: await sha256File(join(opts.out, sigName(name))) });
    }
  }

  writeFileSync(join(opts.out, `SHA256SUMS-${opts.target}.txt`), renderSums(entries));
  for (const { name } of entries) console.log(name);
}

// Run only when executed directly, so the tests can import the helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`error: ${e.message}`);
    process.exit(1);
  });
}
