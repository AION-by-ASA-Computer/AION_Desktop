#!/usr/bin/env node
/**
 * Fails when the versions that name a release disagree.
 *
 * Role: first gate of every job of `.github/workflows/release.yml`. A release is named by the git tag
 * (`v0.1.0`), but the installers get their version from `src-tauri/tauri.conf.json`, the crate from
 * `src-tauri/Cargo.toml` (and its `Cargo.lock` entry), and the updater (a later step) compares against
 * the tauri.conf.json one. If they differ, the user would install "0.1.0" from a release called
 * "0.1.1" (or never be offered an update), so the build is stopped before anything is compiled.
 *
 * Usage: node build/check-release-version.mjs [--tag v0.1.0]
 *   - without --tag it uses GITHUB_REF_NAME when GITHUB_REF_TYPE is "tag" (a tag-triggered run), and
 *     otherwise (manual run from a branch) only checks that the three files agree with each other;
 *   - prints the agreed version on stdout (so the workflow can capture it) and errors on stderr.
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Semantic version with optional pre-release / build suffix, as Tauri and Cargo both require. */
const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;

/**
 * Version of the `[package]` table of a Cargo.toml text. Walks the lines so that a `version = ...`
 * belonging to a later table (a dependency written as `[dependencies.foo]`) is never picked up.
 */
export function cargoPackageVersion(toml) {
  let inPackage = false;
  for (const line of toml.split(/\r?\n/)) {
    const table = line.match(/^\s*\[([^\]]+)\]\s*(#.*)?$/);
    if (table) {
      inPackage = table[1].trim() === "package";
      continue;
    }
    const v = inPackage && line.match(/^\s*version\s*=\s*"([^"]+)"/);
    if (v) return v[1];
  }
  return null;
}

/** Version recorded in Cargo.lock for the package called `name` (`cargo build --locked` fails if stale). */
export function lockVersion(lock, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return lock.match(new RegExp(`\\[\\[package\\]\\]\\s*name = "${escaped}"\\s*version = "([^"]+)"`))?.[1] ?? null;
}

/** Reads the three version sources of the repository. */
export function readVersions(root = ROOT) {
  const tauri = JSON.parse(readFileSync(join(root, "src-tauri", "tauri.conf.json"), "utf8")).version;
  const cargoToml = readFileSync(join(root, "src-tauri", "Cargo.toml"), "utf8");
  const name = cargoToml.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
  const lockText = readFileSync(join(root, "src-tauri", "Cargo.lock"), "utf8");
  return { tauri, cargo: cargoPackageVersion(cargoToml), lock: name ? lockVersion(lockText, name) : null };
}

/**
 * Compares the versions; pure, so the tests can feed it any combination.
 * @param {{tag?: string|null, tauri: string, cargo: string|null, lock: string|null}} v `tag` may be
 *   `v0.1.0`, `0.1.0` or `refs/tags/v0.1.0`; null/empty means "not a tag run"
 * @returns {{version: string|null, problems: string[]}} the agreed version (when there are no problems)
 */
export function checkVersions({ tag, tauri, cargo, lock }) {
  const problems = [];
  if (!tauri || !SEMVER.test(tauri)) problems.push(`tauri.conf.json: version "${tauri}" is not a semantic version`);
  if (!cargo) problems.push("Cargo.toml: could not read [package] version");
  else if (cargo !== tauri) problems.push(`Cargo.toml version ${cargo} != tauri.conf.json version ${tauri}`);
  if (!lock) problems.push("Cargo.lock: could not find the package entry");
  else if (cargo && lock !== cargo) problems.push(`Cargo.lock version ${lock} != Cargo.toml version ${cargo} (run cargo update -p <crate> / cargo check)`);
  if (tag) {
    const fromTag = tag.replace(/^refs\/tags\//, "").replace(/^v/, "");
    if (fromTag !== tauri) problems.push(`tag "${tag}" (version ${fromTag}) != tauri.conf.json version ${tauri}`);
  }
  return { version: problems.length ? null : tauri, problems };
}

function main() {
  const argv = process.argv.slice(2);
  let tag = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--tag") tag = argv[++i];
    else throw new Error(`unknown argument "${argv[i]}"`);
  }
  // A tag-triggered workflow run exposes the tag name; a manual run from a branch must not use it.
  if (tag === null && process.env.GITHUB_REF_TYPE === "tag") tag = process.env.GITHUB_REF_NAME ?? null;

  const { version, problems } = checkVersions({ tag, ...readVersions() });
  if (problems.length) {
    for (const p of problems) console.error(`error: ${p}`);
    process.exit(1);
  }
  console.error(`version ${version}${tag ? ` matches tag ${tag}` : " (no tag: files agree with each other)"}`);
  console.log(version);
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
