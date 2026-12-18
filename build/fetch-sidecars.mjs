#!/usr/bin/env node
/**
 * Downloads the two executables AION Desktop ships next to the app (pi and uv) and stages them.
 *
 * Role: pi (the agent runtime) and uv (runs the PDF extractor) are official third-party binaries,
 * pinned by exact version and SHA-256 in `pi/version.json` and `build/uv-version.json`. This script is
 * the single place that fetches them, so a release build (`pnpm build:release`, the release workflow)
 * and a developer machine (`pnpm setup:pi`) get byte-identical, verified copies.
 *
 * Output:
 *   - default / `--target <triple>`: `build/stage/pi/` and `build/stage/uv/`, which
 *     `src-tauri/tauri.release.conf.json` maps into the bundle resources (`pi/`, `uv/`).
 *   - `--dev`: pi only, into `pi/bin/pi/`, where debug builds of the shell look for it.
 *
 * Security: an archive is extracted ONLY after its size and SHA-256 match the pinned manifest; a
 * mismatch deletes the file and fails the run. Nothing is contacted except the release URLs written
 * in the two manifests.
 *
 * Usage: node build/fetch-sidecars.mjs [--target <rust triple>] [--dev] [--only pi|uv]
 * Dependency-free on purpose (Node >= 22; uses the OS `tar`, which also reads .zip on Windows), so it
 * behaves the same on macOS, Linux and Windows runners.
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Rust target triple -> platform key used by both manifests (same keys as `pi/version.json`).
 * Covers the six platforms the installer supports.
 */
export const TARGETS = {
  "aarch64-apple-darwin": "darwin-arm64",
  "x86_64-apple-darwin": "darwin-x64",
  "aarch64-unknown-linux-gnu": "linux-arm64",
  "x86_64-unknown-linux-gnu": "linux-x64",
  "aarch64-pc-windows-msvc": "windows-arm64",
  "x86_64-pc-windows-msvc": "windows-x64",
};

/** Triple of the machine running the script, used when `--target` is not given. */
export function hostTriple(platform = process.platform, arch = process.arch) {
  const cpu = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : null;
  const os = { darwin: "apple-darwin", linux: "unknown-linux-gnu", win32: "pc-windows-msvc" }[platform];
  if (!cpu || !os) throw new Error(`unsupported host: ${platform}/${arch}`);
  return `${cpu}-${os}`;
}

/** Platform key (`darwin-arm64`, ...) of a Rust triple; throws for anything unsupported. */
export function platformKey(triple) {
  const key = TARGETS[triple];
  if (!key) {
    throw new Error(`unsupported target "${triple}" (expected one of: ${Object.keys(TARGETS).join(", ")})`);
  }
  return key;
}

/** Parses the command line; pure so the tests can exercise it. */
export function parseArgs(argv) {
  const opts = { target: null, dev: false, only: null };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dev") opts.dev = true;
    else if (arg === "--target") opts.target = argv[++i];
    else if (arg === "--only") opts.only = argv[++i];
    else throw new Error(`unknown argument "${arg}"`);
  }
  if (opts.only && !["pi", "uv"].includes(opts.only)) throw new Error(`--only must be pi or uv`);
  if (opts.target !== null && !opts.target) throw new Error("--target needs a value");
  opts.target ??= hostTriple();
  platformKey(opts.target); // validate early, before any download
  if (opts.dev && opts.only === "uv") throw new Error("--dev only stages pi");
  return opts;
}

/** SHA-256 (hex) and size in bytes of a file, streamed so a 60 MB archive is never held in memory. */
export async function digestFile(path) {
  const hash = createHash("sha256");
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    hash.update(chunk);
    size += chunk.length;
  }
  return { sha256: hash.digest("hex"), size };
}

/**
 * Checks an archive against its manifest entry. On any mismatch the file is deleted (so a poisoned
 * or truncated download is never reused from the cache) and an error is thrown. Returns on success.
 */
export async function verifyArchive(path, expected) {
  const actual = await digestFile(path);
  const problems = [];
  if (actual.size !== expected.size) problems.push(`size ${actual.size} != expected ${expected.size}`);
  if (actual.sha256 !== expected.sha256) problems.push(`sha256 ${actual.sha256} != expected ${expected.sha256}`);
  if (problems.length) {
    rmSync(path, { force: true });
    throw new Error(`${expected.file}: verification failed (${problems.join("; ")}); file removed`);
  }
}

/** Reads a manifest and returns the entry (plus download URL) for a platform key. */
export function manifestEntry(manifestPath, key) {
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const entry = manifest.binaries?.[key];
  if (!entry) throw new Error(`${manifestPath}: no entry for ${key}`);
  return { version: manifest.version, url: `${manifest.release_url}/${entry.file}`, ...entry };
}

/** Downloads `url` to `dest` through a `.part` file, following redirects (GitHub serves from a CDN). */
async function download(url, dest) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`download of ${url} failed: HTTP ${res.status}`);
  const part = `${dest}.part`;
  await pipeline(Readable.fromWeb(res.body), createWriteStream(part));
  renameSync(part, dest);
}

/**
 * Returns the path of a verified archive in the download cache, downloading it when it is missing
 * or fails verification. The cache is re-hashed on every run: cheap, and it catches a corrupted file.
 */
async function fetchVerified(entry, cacheDir) {
  mkdirSync(cacheDir, { recursive: true });
  const path = join(cacheDir, entry.file);
  if (existsSync(path)) {
    try {
      await verifyArchive(path, entry);
      console.log(`  cached ${entry.file} (sha256 ok)`);
      return path;
    } catch (e) {
      console.log(`  discarding cached copy: ${e.message}`);
    }
  }
  console.log(`  downloading ${entry.url}`);
  await download(entry.url, path);
  await verifyArchive(path, entry); // throws, and deletes the file, on mismatch
  console.log(`  verified ${entry.file} (${entry.size} bytes, sha256 ok)`);
  return path;
}

/**
 * Extracts an archive with the OS `tar` (bsdtar reads .tar.gz and .zip). On Windows the System32
 * copy is used explicitly: Git for Windows puts a GNU tar earlier in PATH that cannot read zip.
 */
function extractArchive(archive, destDir) {
  const tar =
    process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
  const r = spawnSync(tar, ["-xf", archive, "-C", destDir], { stdio: "inherit" });
  if (r.status !== 0) throw new Error(`could not extract ${archive} (tar exit ${r.status ?? r.error})`);
}

/**
 * The folder that actually holds the files: archives either have one top-level folder
 * (pi's `pi/`, uv's `uv-<triple>/`) or are flat (uv's Windows zip).
 */
export function archiveRoot(dir) {
  const entries = readdirSync(dir);
  if (entries.length === 1 && statSync(join(dir, entries[0])).isDirectory()) return join(dir, entries[0]);
  return dir;
}

/** Replaces `dest` by `src` (a fresh folder), so a failed run never leaves a half-staged sidecar. */
function replaceDir(src, dest) {
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dirname(dest), { recursive: true });
  renameSync(src, dest);
}

/**
 * Downloads, verifies, extracts and stages one sidecar.
 * @param {"pi"|"uv"} name
 * @param {string} key platform key of the target
 * @param {string} dest folder that receives the files
 * @param {string} cacheDir download cache
 */
async function stage(name, key, dest, cacheDir) {
  const manifest = name === "pi" ? join(ROOT, "pi", "version.json") : join(ROOT, "build", "uv-version.json");
  const entry = manifestEntry(manifest, key);
  console.log(`${name} ${entry.version} for ${key}`);
  const archive = await fetchVerified(entry, cacheDir);

  // Extract into a scratch folder next to the destination (same filesystem, so the final rename is atomic).
  mkdirSync(dirname(dest), { recursive: true });
  const scratch = mkdtempSync(join(dirname(dest), `.extract-${name}-`));
  try {
    extractArchive(archive, scratch);
    const root = archiveRoot(scratch);
    const exe = key.startsWith("windows") ? `${name}.exe` : name;
    if (!existsSync(join(root, exe))) throw new Error(`${entry.file}: ${exe} not found after extraction`);

    if (name === "pi") {
      // pi needs the files beside it (theme/, package.json, .wasm, native/): keep the whole folder.
      if (!key.startsWith("windows")) chmodSync(join(root, exe), 0o755);
      replaceDir(root, dest);
    } else {
      // uv: only the one executable is needed (uvx/uvw would just add size).
      const only = join(scratch, "uv-only");
      mkdirSync(only);
      copyFileSync(join(root, exe), join(only, exe));
      if (!key.startsWith("windows")) chmodSync(join(only, exe), 0o755);
      replaceDir(only, dest);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  console.log(`  staged -> ${dest}`);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const key = platformKey(opts.target);
  const cacheDir = join(ROOT, "build", "stage", ".downloads");
  if (opts.dev) {
    // Debug builds of the shell look for pi in pi/bin/pi/ (see src-tauri/src/pi.rs).
    await stage("pi", key, join(ROOT, "pi", "bin", "pi"), cacheDir);
    return;
  }
  if (opts.only !== "uv") await stage("pi", key, join(ROOT, "build", "stage", "pi"), cacheDir);
  if (opts.only !== "pi") await stage("uv", key, join(ROOT, "build", "stage", "uv"), cacheDir);
}

// Run only when executed directly, so the tests can import the helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => {
    console.error(`error: ${e.message}`);
    process.exit(1);
  });
}
