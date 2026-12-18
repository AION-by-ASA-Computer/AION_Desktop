#!/usr/bin/env node
/**
 * Writes `latest.json`, the manifest the installed apps read to learn that a newer version exists.
 *
 * Role: runs in the publishing job of `.github/workflows/release.yml`, after `collect-installers.mjs
 * --merge` has gathered the artifacts of the six builds in one folder and the checksums were verified.
 * The file is then uploaded to the draft release together with the installers. The apps fetch it from
 * `https://github.com/<repo>/releases/latest/download/latest.json` (endpoint in
 * `src-tauri/tauri.release.conf.json`), i.e. from the newest NON-draft, NON-pre-release release.
 *
 * Format (Tauri updater "static JSON"):
 *   { "version": "0.1.1", "notes": "...", "pub_date": "<RFC 3339>",
 *     "platforms": { "<os>-<arch>": { "signature": "<content of the .sig>", "url": "<download url>" } } }
 * `url` points at the RENAMED asset (`AION-Agents-Desktop_<ver>_<target>.<ext>`), the one that is
 * really attached to the release, never at Tauri's original name with spaces.
 *
 * What the updater downloads per platform: the NSIS setup (Windows), the `.app.tar.gz` (macOS) and
 * the AppImage (Linux). The `.deb` and the DMG are for manual installs and are not listed.
 *
 * The script is strict on purpose: a missing platform, a missing/empty/garbled signature or a missing
 * payload fails the run, because a `latest.json` that is wrong for one platform would break updates
 * for every user of that platform the moment the draft is published.
 *
 * Usage:
 *   node build/make-latest-json.mjs --dir release-out --repo <owner/name> --out release-out/latest.json
 *        [--notes "text" | --notes-file file] [--tag v0.1.0] [--pub-date <RFC 3339>]
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ALL_TARGETS, assetName, sigName } from "./collect-installers.mjs";
import { readVersions } from "./check-release-version.mjs";

/** Rust target -> `<os>-<arch>` key of the Tauri updater, with the kind of file it downloads. */
export const PLATFORMS = {
  "x86_64-pc-windows-msvc": { key: "windows-x86_64", kind: "nsis" },
  "aarch64-pc-windows-msvc": { key: "windows-aarch64", kind: "nsis" },
  "aarch64-apple-darwin": { key: "darwin-aarch64", kind: "apptargz" },
  "x86_64-apple-darwin": { key: "darwin-x86_64", kind: "apptargz" },
  "x86_64-unknown-linux-gnu": { key: "linux-x86_64", kind: "appimage" },
  "aarch64-unknown-linux-gnu": { key: "linux-aarch64", kind: "appimage" },
};

/**
 * Is `text` a signature file as `tauri build` writes it? The `.sig` is the base64 of a minisign
 * signature file: an "untrusted comment" line, the signature, a "trusted comment" line and the
 * signature of that comment. Anything else (empty file, error message, truncated copy) is refused.
 * @returns {string|null} the reason it is invalid, or null when it looks right
 */
export function signatureProblem(text) {
  const sig = text.trim();
  if (!sig) return "empty";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(sig)) return "not base64";
  const lines = Buffer.from(sig, "base64").toString("utf8").split("\n");
  if (!lines[0]?.startsWith("untrusted comment:")) return "not a minisign signature (no untrusted comment)";
  if (!lines[2]?.startsWith("trusted comment:")) return "not a minisign signature (no trusted comment)";
  return null;
}

/**
 * Builds the manifest. Pure: the files are reached only through `readSig`, so tests need no disk.
 * @param {object} p
 * @param {string} p.version   version being released (without the `v`)
 * @param {string} p.notes     release notes shown by the app
 * @param {string} p.pubDate   publication time, RFC 3339
 * @param {string} p.repo      `<owner>/<name>` of the GitHub repository
 * @param {string} p.tag       git tag of the release (`v<version>`)
 * @param {(asset: string) => string} p.readSig  content of the `.sig` of a released asset (throws if absent)
 * @returns {{version: string, notes: string, pub_date: string, platforms: Record<string, {signature: string, url: string}>}}
 */
export function buildLatestJson({ version, notes, pubDate, repo, tag, readSig }) {
  const platforms = {};
  for (const target of ALL_TARGETS) {
    const { key, kind } = PLATFORMS[target];
    const asset = assetName(version, target, kind);
    let signature;
    try {
      signature = readSig(sigName(asset)).trim();
    } catch {
      throw new Error(`${key}: signature ${sigName(asset)} not found`);
    }
    const bad = signatureProblem(signature);
    if (bad) throw new Error(`${key}: signature ${sigName(asset)} is invalid (${bad})`);
    platforms[key] = { signature, url: `https://github.com/${repo}/releases/download/${tag}/${asset}` };
  }
  return { version, notes, pub_date: pubDate, platforms };
}

function parseArgs(argv) {
  const opts = { dir: null, repo: null, out: null, notes: "", tag: null, pubDate: new Date().toISOString() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dir") opts.dir = resolve(argv[++i]);
    else if (a === "--repo") opts.repo = argv[++i];
    else if (a === "--out") opts.out = resolve(argv[++i]);
    else if (a === "--notes") opts.notes = argv[++i];
    else if (a === "--notes-file") opts.notes = readFileSync(argv[++i], "utf8");
    else if (a === "--tag") opts.tag = argv[++i];
    else if (a === "--pub-date") opts.pubDate = argv[++i];
    else throw new Error(`unknown argument "${a}"`);
  }
  if (!opts.dir || !opts.out) throw new Error("--dir and --out are required");
  if (!opts.repo || !/^[\w.-]+\/[\w.-]+$/.test(opts.repo)) throw new Error("--repo <owner/name> is required");
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const version = readVersions().tauri;
  const tag = opts.tag ?? `v${version}`;
  if (tag !== `v${version}`) throw new Error(`tag ${tag} does not match version ${version}`);
  // Each payload must really be attached to the release, or the URL would be a 404 for the app.
  for (const target of ALL_TARGETS) {
    const asset = assetName(version, target, PLATFORMS[target].kind);
    if (!existsSync(join(opts.dir, asset))) throw new Error(`payload ${asset} not found in ${opts.dir}`);
  }
  const manifest = buildLatestJson({
    version,
    notes: opts.notes.trim(),
    pubDate: opts.pubDate,
    repo: opts.repo,
    tag,
    readSig: (name) => readFileSync(join(opts.dir, name), "utf8"),
  });
  writeFileSync(opts.out, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${opts.out}: ${Object.keys(manifest.platforms).join(", ")}`);
}

// Run only when executed directly, so the tests can import the helpers above.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main();
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
}
