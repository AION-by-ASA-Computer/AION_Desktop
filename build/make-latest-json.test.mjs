/**
 * Tests for build/make-latest-json.mjs: manifest shape, per-platform keys and URLs, and the
 * refusals (missing / garbled signature, missing payload) that keep a broken manifest from shipping.
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ALL_TARGETS, allExpectedAssets } from "./collect-installers.mjs";
import { readVersions } from "./check-release-version.mjs";
import { PLATFORMS, buildLatestJson, signatureProblem } from "./make-latest-json.mjs";

const SCRIPT = fileURLToPath(new URL("./make-latest-json.mjs", import.meta.url));

/** A signature file shaped like the one `tauri build` writes (base64 of a minisign signature). */
const FAKE_SIG = Buffer.from(
  "untrusted comment: signature from tauri secret key\nRUTfake==\ntrusted comment: timestamp:1\tfile:x\nZmFrZQ==\n",
).toString("base64");

const base = { version: "0.1.1", notes: "n", pubDate: "2026-01-01T00:00:00.000Z", repo: "o/r", tag: "v0.1.1" };

// Scenario: every one of the six platforms is listed, with the renamed asset's URL and its signature.
test("buildLatestJson lists the six platforms with renamed asset URLs", () => {
  const m = buildLatestJson({ ...base, readSig: () => FAKE_SIG });
  assert.equal(m.version, "0.1.1");
  assert.equal(m.pub_date, base.pubDate);
  assert.deepEqual(Object.keys(m.platforms).sort(), [
    "darwin-aarch64", "darwin-x86_64", "linux-aarch64", "linux-x86_64", "windows-aarch64", "windows-x86_64",
  ]);
  assert.equal(
    m.platforms["windows-x86_64"].url,
    "https://github.com/o/r/releases/download/v0.1.1/AION-Agents-Desktop_0.1.1_x86_64-pc-windows-msvc-setup.exe",
  );
  assert.equal(
    m.platforms["darwin-aarch64"].url,
    "https://github.com/o/r/releases/download/v0.1.1/AION-Agents-Desktop_0.1.1_aarch64-apple-darwin.app.tar.gz",
  );
  assert.ok(m.platforms["linux-aarch64"].url.endsWith("_aarch64-unknown-linux-gnu.AppImage"));
  assert.equal(m.platforms["linux-x86_64"].signature, FAKE_SIG);
});

// Scenario: the signature is read from the `.sig` of the SAME renamed asset the URL points to.
test("buildLatestJson reads each signature next to its payload", () => {
  const asked = [];
  buildLatestJson({ ...base, readSig: (n) => (asked.push(n), FAKE_SIG) });
  assert.equal(asked.length, 6);
  assert.ok(asked.every((n) => n.endsWith(".sig")));
  assert.ok(asked.includes("AION-Agents-Desktop_0.1.1_x86_64-apple-darwin.app.tar.gz.sig"));
});

// Scenario: a missing .sig, or one that is empty or not a minisign file, fails with the platform named.
test("buildLatestJson refuses missing or garbled signatures", () => {
  assert.throws(() => buildLatestJson({ ...base, readSig: () => { throw new Error("ENOENT"); } }), /windows-x86_64: signature .* not found/);
  assert.throws(() => buildLatestJson({ ...base, readSig: () => "  \n" }), /windows-x86_64.*empty/);
  assert.throws(() => buildLatestJson({ ...base, readSig: () => "oops, an error page" }), /not base64/);
  const other = Buffer.from("hello\nworld\n").toString("base64");
  assert.throws(() => buildLatestJson({ ...base, readSig: () => other }), /no untrusted comment/);
});

// Scenario: signatureProblem accepts the real shape and trims the trailing newline of the file.
test("signatureProblem accepts a tauri-shaped signature", () => {
  assert.equal(signatureProblem(`${FAKE_SIG}\n`), null);
  const noTrusted = Buffer.from("untrusted comment: x\nRUT\nsomething else\n").toString("base64");
  assert.match(signatureProblem(noTrusted), /no trusted comment/);
});

// Scenario: the platform table covers exactly the release matrix.
test("PLATFORMS covers every release target", () => {
  assert.deepEqual(Object.keys(PLATFORMS).sort(), [...ALL_TARGETS].sort());
});

// Scenario: end to end on a fake merged folder; and a missing payload fails the CLI.
test("the CLI writes latest.json and refuses a missing payload", () => {
  const work = mkdtempSync(join(tmpdir(), "latest-"));
  try {
    const v = readVersions().tauri;
    for (const name of allExpectedAssets(v)) writeFileSync(join(work, name), name.endsWith(".sig") ? FAKE_SIG : "bytes");
    const out = join(work, "latest.json");
    execFileSync(process.execPath, [SCRIPT, "--dir", work, "--repo", "o/r", "--notes", " Release notes ", "--out", out]);
    const m = JSON.parse(readFileSync(out, "utf8"));
    assert.equal(m.version, v);
    assert.equal(m.notes, "Release notes");
    assert.equal(Object.keys(m.platforms).length, 6);
    assert.ok(Number.isFinite(Date.parse(m.pub_date)));

    rmSync(join(work, `AION-Agents-Desktop_${v}_aarch64-apple-darwin.app.tar.gz`));
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--dir", work, "--repo", "o/r", "--out", out], { stdio: "pipe" }),
      (e) => /payload .*app\.tar\.gz not found/.test(String(e.stderr)),
    );
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--dir", work, "--out", out], { stdio: "pipe" }),
      (e) => /--repo/.test(String(e.stderr)),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
