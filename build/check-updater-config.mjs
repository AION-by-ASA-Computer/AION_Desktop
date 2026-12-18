#!/usr/bin/env node
/**
 * Stops a release build early when the in-app updater is not set up to produce a usable release.
 *
 * Role: a gate in `.github/workflows/release.yml` (right after the version check, in every build job).
 * With `bundle.createUpdaterArtifacts` Tauri needs the private signing key, and the apps need the
 * matching public key inside them; if either is missing the build would run for 30 minutes and then
 * fail, or worse produce a release whose updates no app can verify. This script says what is wrong
 * in seconds, in words the person who set up the repository can act on (see `build/README.md`, "Updates").
 *
 * Checks, all on `src-tauri/tauri.release.conf.json`:
 *  - `bundle.createUpdaterArtifacts` is true (otherwise no `.sig` files and no updater payloads);
 *  - `plugins.updater.pubkey` is a real minisign public key, not the committed placeholder;
 *  - `plugins.updater.endpoints` is exactly the `releases/latest/download/latest.json` of this repository
 *    over https (a typo would silently disable updates for everyone);
 *  - with `--require-private-key`: the `TAURI_SIGNING_PRIVATE_KEY` environment variable is not empty.
 *
 * Usage: node build/check-updater-config.mjs --repo <owner/name> [--require-private-key] [--config <file>]
 */

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Value committed until the real key exists; must match `PLACEHOLDER_PUBKEY` in `src-tauri/src/updater.rs`. */
export const PLACEHOLDER_PUBKEY = "REPLACE_WITH_MINISIGN_PUBLIC_KEY";

/**
 * Checks a public key as `pnpm tauri signer generate` writes it to `<name>.key.pub`: the base64 of a
 * minisign public key file (an "untrusted comment" line, then a line starting with `RW`).
 * @returns {string|null} what is wrong, or null
 */
export function pubkeyProblem(pubkey) {
  if (typeof pubkey !== "string" || !pubkey.trim()) return "plugins.updater.pubkey is missing";
  if (pubkey.trim() === PLACEHOLDER_PUBKEY) {
    return "plugins.updater.pubkey is still the placeholder: generate the key pair (pnpm tauri signer generate) and paste the PUBLIC key";
  }
  const text = Buffer.from(pubkey.trim(), "base64").toString("utf8");
  const lines = text.split("\n");
  if (!lines[0]?.startsWith("untrusted comment:") || !/^RW[A-Za-z0-9+/=]{20,}$/.test(lines[1]?.trim() ?? "")) {
    return "plugins.updater.pubkey is not a minisign public key (paste the whole content of the .key.pub file, not the private key)";
  }
  return null;
}

/**
 * All problems of an updater configuration.
 * @param {object} conf  parsed `tauri.release.conf.json`
 * @param {{repo: string, privateKey?: string, requirePrivateKey?: boolean}} opts
 * @returns {string[]} human readable problems; empty when the setup is usable
 */
export function checkUpdaterConfig(conf, { repo, privateKey, requirePrivateKey = false }) {
  const problems = [];
  if (conf?.bundle?.createUpdaterArtifacts !== true) {
    problems.push("bundle.createUpdaterArtifacts must be true (no signed updater payloads otherwise)");
  }
  const updater = conf?.plugins?.updater;
  if (!updater) {
    problems.push("plugins.updater is missing");
  } else {
    const keyProblem = pubkeyProblem(updater.pubkey);
    if (keyProblem) problems.push(keyProblem);
    const expected = `https://github.com/${repo}/releases/latest/download/latest.json`;
    const endpoints = updater.endpoints;
    if (!Array.isArray(endpoints) || endpoints.length !== 1 || String(endpoints[0]).toLowerCase() !== expected.toLowerCase()) {
      problems.push(`plugins.updater.endpoints must be exactly [${expected}]`);
    }
  }
  if (requirePrivateKey && !(privateKey ?? "").trim()) {
    problems.push("TAURI_SIGNING_PRIVATE_KEY is empty: add the private key as a repository secret with that name");
  }
  return problems;
}

function main() {
  const argv = process.argv.slice(2);
  let repo = null;
  let config = join(ROOT, "src-tauri", "tauri.release.conf.json");
  let requirePrivateKey = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--repo") repo = argv[++i];
    else if (argv[i] === "--config") config = resolve(argv[++i]);
    else if (argv[i] === "--require-private-key") requirePrivateKey = true;
    else throw new Error(`unknown argument "${argv[i]}"`);
  }
  if (!repo) throw new Error("--repo <owner/name> is required");
  const problems = checkUpdaterConfig(JSON.parse(readFileSync(config, "utf8")), {
    repo,
    privateKey: process.env.TAURI_SIGNING_PRIVATE_KEY,
    requirePrivateKey,
  });
  if (problems.length) throw new Error(`the updater is not ready for a release:\n  - ${problems.join("\n  - ")}\nSee build/README.md, section "Updates".`);
  console.log("updater configuration OK");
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
