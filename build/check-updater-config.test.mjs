/**
 * Tests for build/check-updater-config.mjs: what counts as a usable updater setup for a release, and
 * that the committed `tauri.release.conf.json` is in the expected "placeholder" state.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { PLACEHOLDER_PUBKEY, checkUpdaterConfig, pubkeyProblem } from "./check-updater-config.mjs";

const SCRIPT = fileURLToPath(new URL("./check-updater-config.mjs", import.meta.url));
const RELEASE_CONF = fileURLToPath(new URL("../src-tauri/tauri.release.conf.json", import.meta.url));
const REPO = "AION-by-ASA-Computer/AION_Desktop";

/** Same shape as the output of `tauri signer generate` (<name>.key.pub): base64 of a minisign .pub file. */
const GOOD_KEY = Buffer.from("untrusted comment: minisign public key: ABCDEF0123456789\nRWSdGVzdGtleXRlc3RrZXl0ZXN0a2V5dGVzdA==\n").toString("base64");
const ENDPOINT = `https://github.com/${REPO}/releases/latest/download/latest.json`;
const good = () => ({ bundle: { createUpdaterArtifacts: true }, plugins: { updater: { pubkey: GOOD_KEY, endpoints: [ENDPOINT] } } });

// Scenario: a complete setup passes, with or without the private key requirement being met.
test("a complete setup has no problems", () => {
  assert.deepEqual(checkUpdaterConfig(good(), { repo: REPO }), []);
  assert.deepEqual(checkUpdaterConfig(good(), { repo: REPO, requirePrivateKey: true, privateKey: "k" }), []);
});

// Scenario: the committed placeholder, an empty value, a private key pasted by mistake are all refused.
test("pubkeyProblem refuses placeholders and non-keys", () => {
  assert.match(pubkeyProblem(PLACEHOLDER_PUBKEY), /placeholder/);
  assert.match(pubkeyProblem(""), /missing/);
  assert.match(pubkeyProblem(undefined), /missing/);
  const secret = Buffer.from("untrusted comment: rsign encrypted secret key\nRWRTY0Iy\n").toString("base64");
  assert.match(pubkeyProblem(secret), /not a minisign public key/);
  assert.equal(pubkeyProblem(GOOD_KEY), null);
});

// Scenario: each wrong piece of the configuration is reported on its own.
test("checkUpdaterConfig reports every wrong piece", () => {
  const c = good();
  c.bundle.createUpdaterArtifacts = false;
  c.plugins.updater.endpoints = ["http://github.com/x/y/releases/latest/download/latest.json"];
  const joined = checkUpdaterConfig(c, { repo: REPO }).join("\n");
  assert.match(joined, /createUpdaterArtifacts/);
  assert.match(joined, /endpoints must be exactly/);
  assert.match(checkUpdaterConfig({}, { repo: REPO }).join("\n"), /plugins\.updater is missing/);
  // Repository names compare case-insensitively (GitHub does).
  assert.deepEqual(checkUpdaterConfig(good(), { repo: REPO.toLowerCase() }), []);
});

// Scenario: the release workflow needs the signing secret; an empty one is named explicitly.
test("an empty signing key is reported only when required", () => {
  assert.deepEqual(checkUpdaterConfig(good(), { repo: REPO, privateKey: "" }), []);
  assert.match(checkUpdaterConfig(good(), { repo: REPO, privateKey: " ", requirePrivateKey: true }).join(), /TAURI_SIGNING_PRIVATE_KEY is empty/);
});

// Scenario: the committed config is always complete except, until the manual key step is done, for the
// public key. Once the real key is pasted this test must keep passing (no problems at all); while the
// placeholder is there the CLI must refuse, which is the safety net against building a release too early.
test("the committed config is complete except possibly the real public key", () => {
  const conf = JSON.parse(readFileSync(RELEASE_CONF, "utf8"));
  const problems = checkUpdaterConfig(conf, { repo: REPO });
  if (conf.plugins.updater.pubkey === PLACEHOLDER_PUBKEY) {
    assert.equal(problems.length, 1, problems.join("\n"));
    assert.match(problems[0], /placeholder/);
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--repo", REPO], { stdio: "pipe" }),
      (e) => /not ready for a release/.test(String(e.stderr)),
    );
  } else {
    assert.deepEqual(problems, []);
  }
});
