/**
 * Tests for build/collect-installers.mjs: naming, expectations per target and the file collection,
 * run against a throw-away fake Tauri bundle directory (no real build needed).
 */

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ALL_TARGETS, allExpectedAssets, assetName, checkCompleteness, expectedKinds, findInstaller, renderSums, sha256File } from "./collect-installers.mjs";
import { readVersions } from "./check-release-version.mjs";

const SCRIPT = fileURLToPath(new URL("./collect-installers.mjs", import.meta.url));

// Scenario: each platform expects exactly the installers the workflow matrix builds.
test("expectedKinds per target", () => {
  assert.deepEqual(expectedKinds("x86_64-pc-windows-msvc"), ["nsis"]);
  assert.deepEqual(expectedKinds("aarch64-pc-windows-msvc"), ["nsis"]);
  assert.deepEqual(expectedKinds("aarch64-apple-darwin"), ["dmg", "apptargz"]);
  assert.deepEqual(expectedKinds("x86_64-unknown-linux-gnu"), ["appimage", "deb"]);
  assert.throws(() => expectedKinds("wasm32-unknown-unknown"), /unsupported/);
});

// Scenario: released names never contain spaces (GitHub would turn them into dots and break checksums).
test("assetName is space-free and carries version and target", () => {
  assert.equal(assetName("0.1.0", "x86_64-pc-windows-msvc", "nsis"), "AION-Agents-Desktop_0.1.0_x86_64-pc-windows-msvc-setup.exe");
  assert.equal(assetName("0.1.0", "aarch64-apple-darwin", "dmg"), "AION-Agents-Desktop_0.1.0_aarch64-apple-darwin.dmg");
  assert.equal(assetName("0.1.0", "x86_64-apple-darwin", "apptargz"), "AION-Agents-Desktop_0.1.0_x86_64-apple-darwin.app.tar.gz");
  for (const kind of ["nsis", "dmg", "apptargz", "appimage", "deb"]) assert.ok(!/\s/.test(assetName("1.2.3", "t", kind)));
});

// Scenario: sums are in the format `sha256sum -c` reads.
test("renderSums uses the two-space sha256sum format", () => {
  assert.equal(renderSums([{ hash: "ab", name: "x.dmg" }, { hash: "cd", name: "y.deb" }]), "ab  x.dmg\ncd  y.deb\n");
});

// Scenario: end to end on a fake bundle dir: installers renamed, bare .app ignored, sums match.
test("the CLI collects, renames and checksums the installers", async () => {
  const work = mkdtempSync(join(tmpdir(), "collect-"));
  try {
    const bundle = join(work, "bundle");
    mkdirSync(join(bundle, "appimage"), { recursive: true });
    mkdirSync(join(bundle, "deb"), { recursive: true });
    mkdirSync(join(bundle, "macos", "AION Agents Desktop.app"), { recursive: true });
    writeFileSync(join(bundle, "appimage", "AION Agents Desktop_0.1.0_amd64.AppImage"), "appimage-bytes");
    writeFileSync(join(bundle, "appimage", "AION Agents Desktop_0.1.0_amd64.AppImage.sig"), "appimage-sig");
    writeFileSync(join(bundle, "deb", "AION Agents Desktop_0.1.0_amd64.deb"), "deb-bytes");
    assert.equal(findInstaller(bundle, "nsis"), null);

    const out = join(work, "out");
    const target = "x86_64-unknown-linux-gnu";
    execFileSync(process.execPath, [SCRIPT, "--target", target, "--bundle-dir", bundle, "--out", out]);

    const version = readVersions().tauri;
    const files = readdirSync(out).sort();
    assert.deepEqual(files, [
      `AION-Agents-Desktop_${version}_${target}.AppImage`,
      `AION-Agents-Desktop_${version}_${target}.AppImage.sig`,
      `AION-Agents-Desktop_${version}_${target}.deb`,
      `SHA256SUMS-${target}.txt`,
    ]);
    const sums = readFileSync(join(out, `SHA256SUMS-${target}.txt`), "utf8");
    assert.equal(readFileSync(join(out, `AION-Agents-Desktop_${version}_${target}.AppImage.sig`), "utf8"), "appimage-sig");
    for (const f of files.filter((n) => !n.startsWith("SHA256SUMS"))) {
      assert.ok(sums.includes(`${await sha256File(join(out, f))}  ${f}\n`), f);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// Scenario: macOS yields the DMG plus the signed .app.tar.gz; the bare .app folder is still ignored.
test("the CLI collects the macOS updater payload with its signature", () => {
  const work = mkdtempSync(join(tmpdir(), "collect-"));
  try {
    const bundle = join(work, "bundle");
    mkdirSync(join(bundle, "dmg"), { recursive: true });
    mkdirSync(join(bundle, "macos", "AION Agents Desktop.app"), { recursive: true });
    writeFileSync(join(bundle, "dmg", "AION Agents Desktop_0.1.0_aarch64.dmg"), "dmg");
    writeFileSync(join(bundle, "macos", "AION Agents Desktop.app.tar.gz"), "tgz");
    writeFileSync(join(bundle, "macos", "AION Agents Desktop.app.tar.gz.sig"), "sig");
    const out = join(work, "out");
    execFileSync(process.execPath, [SCRIPT, "--target", "aarch64-apple-darwin", "--bundle-dir", bundle, "--out", out]);
    const v = readVersions().tauri;
    assert.deepEqual(readdirSync(out).sort(), [
      `AION-Agents-Desktop_${v}_aarch64-apple-darwin.app.tar.gz`,
      `AION-Agents-Desktop_${v}_aarch64-apple-darwin.app.tar.gz.sig`,
      `AION-Agents-Desktop_${v}_aarch64-apple-darwin.dmg`,
      "SHA256SUMS-aarch64-apple-darwin.txt",
    ]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// Scenario: an updater payload without its .sig fails the build (an unverifiable update must not ship).
test("the CLI fails when the signature of an updater payload is missing", () => {
  const work = mkdtempSync(join(tmpdir(), "collect-"));
  try {
    const bundle = join(work, "bundle");
    mkdirSync(join(bundle, "nsis"), { recursive: true });
    writeFileSync(join(bundle, "nsis", "AION Agents Desktop_0.1.0_x64-setup.exe"), "exe");
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--target", "x86_64-pc-windows-msvc", "--bundle-dir", bundle, "--out", join(work, "o")], { stdio: "pipe" }),
      (e) => /no signature next to/.test(String(e.stderr)),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// Scenario: a missing installer fails the run instead of producing a half-empty release.
test("the CLI fails when an expected installer is missing", () => {
  const work = mkdtempSync(join(tmpdir(), "collect-"));
  try {
    assert.throws(
      () => execFileSync(process.execPath, [SCRIPT, "--target", "aarch64-apple-darwin", "--bundle-dir", work, "--out", join(work, "o")], { stdio: "pipe" }),
      (e) => /no dmg installer/.test(String(e.stderr)),
    );
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});

// Scenario: the publishing job refuses an incomplete or polluted artifact set.
test("checkCompleteness flags missing and unexpected files", () => {
  const v = "0.1.0";
  const full = [...allExpectedAssets(v), ...ALL_TARGETS.map((t) => `SHA256SUMS-${t}.txt`), "SIGNING-aarch64-apple-darwin.txt"];
  assert.deepEqual(checkCompleteness(full, v), []);
  // 2 NSIS + 2 DMG + 2 .app.tar.gz + 2x(AppImage + deb) = 10 files, plus 6 signatures
  assert.equal(allExpectedAssets(v).length, 16);
  const broken = full.filter((f) => !f.endsWith("apple-darwin.dmg")).concat("stray.bin");
  const problems = checkCompleteness(broken, v).join("\n");
  assert.match(problems, /missing .*apple-darwin\.dmg/);
  assert.match(problems, /unexpected file stray\.bin/);
});

// Scenario: --merge writes one sorted SHA256SUMS.txt and removes the per-target files.
test("the --merge mode merges the per-target sums", () => {
  const work = mkdtempSync(join(tmpdir(), "merge-"));
  try {
    const v = readVersions().tauri;
    for (const name of allExpectedAssets(v)) writeFileSync(join(work, name), name);
    for (const t of ALL_TARGETS) {
      const mine = allExpectedAssets(v).filter((n) => n.includes(`_${t}.`) || n.includes(`_${t}-`));
      writeFileSync(join(work, `SHA256SUMS-${t}.txt`), renderSums(mine.map((name) => ({ hash: "00", name }))));
    }
    execFileSync(process.execPath, [SCRIPT, "--merge", work]);
    const files = readdirSync(work);
    assert.ok(files.includes("SHA256SUMS.txt"));
    assert.ok(!files.some((f) => f.startsWith("SHA256SUMS-")));
    const lines = readFileSync(join(work, "SHA256SUMS.txt"), "utf8").trim().split("\n");
    assert.equal(lines.length, 16);
    assert.deepEqual(lines.map((l) => l.slice(4)), [...lines.map((l) => l.slice(4))].sort((a, b) => a.localeCompare(b)));
    rmSync(join(work, allExpectedAssets(v)[0]));
    assert.throws(() => execFileSync(process.execPath, [SCRIPT, "--merge", work], { stdio: "pipe" }), (e) => /incomplete release set/.test(String(e.stderr)));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
});
