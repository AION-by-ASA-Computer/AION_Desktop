/**
 * Tests for build/fetch-sidecars.mjs (run with `node --test build/`, or `pnpm test:sidecars`).
 *
 * They cover what must never regress in the supply chain of the shipped binaries: an archive whose
 * hash or size differs from the manifest is rejected and deleted, and the six supported targets are
 * known to both manifests. No network is used.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dirname, resolve } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { TARGETS, archiveRoot, hostTriple, manifestEntry, parseArgs, platformKey, verifyArchive } from "./fetch-sidecars.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const scratch = mkdtempSync(join(tmpdir(), "aion-sidecars-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/** Writes a small file and returns it with a matching manifest entry. */
function sample(name, content = "hello sidecar") {
  const path = join(scratch, name);
  writeFileSync(path, content);
  const entry = {
    file: name,
    size: Buffer.byteLength(content),
    sha256: createHash("sha256").update(content).digest("hex"),
  };
  return { path, entry };
}

describe("verifyArchive", () => {
  it("accepts a file whose size and sha256 match the manifest", async () => {
    const { path, entry } = sample("ok.tgz");
    await verifyArchive(path, entry);
    assert.ok(existsSync(path), "a valid archive is kept");
  });

  it("rejects a wrong sha256 and deletes the file so it cannot be reused", async () => {
    const { path, entry } = sample("badhash.tgz");
    await assert.rejects(verifyArchive(path, { ...entry, sha256: "0".repeat(64) }), /sha256/);
    assert.ok(!existsSync(path), "the tampered archive must be removed");
  });

  it("rejects a wrong size (truncated download) and deletes the file", async () => {
    const { path, entry } = sample("badsize.tgz");
    await assert.rejects(verifyArchive(path, { ...entry, size: entry.size + 1 }), /size/);
    assert.ok(!existsSync(path));
  });
});

describe("targets", () => {
  it("maps every supported triple to a platform key present in BOTH manifests", () => {
    for (const [triple, key] of Object.entries(TARGETS)) {
      for (const manifest of [join(ROOT, "pi", "version.json"), join(ROOT, "build", "uv-version.json")]) {
        const entry = manifestEntry(manifest, key);
        assert.match(entry.sha256, /^[0-9a-f]{64}$/, `${triple} in ${manifest}`);
        assert.ok(entry.size > 0);
      }
    }
    assert.equal(Object.keys(TARGETS).length, 6);
  });

  it("refuses an unknown target before downloading anything", () => {
    assert.throws(() => parseArgs(["--target", "riscv64-unknown-linux-gnu"]), /unsupported target/);
    assert.throws(() => platformKey("x86_64-unknown-freebsd"), /unsupported target/);
  });

  it("defaults to the host triple and accepts --dev and --only", () => {
    assert.equal(parseArgs([]).target, hostTriple());
    assert.deepEqual(parseArgs(["--dev", "--target", "aarch64-apple-darwin"]), {
      target: "aarch64-apple-darwin",
      dev: true,
      only: null,
    });
    assert.throws(() => parseArgs(["--dev", "--only", "uv"]), /only stages pi/);
    assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  });

  it("uv manifest pins an exact version and a release url matching it", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "build", "uv-version.json"), "utf8"));
    assert.match(manifest.version, /^\d+\.\d+\.\d+$/);
    assert.ok(manifest.release_url.endsWith(`/${manifest.version}`));
  });
});

describe("archiveRoot", () => {
  it("descends into a single top-level folder and stays put for a flat archive", () => {
    const wrapped = join(scratch, "wrapped");
    mkdirSync(join(wrapped, "uv-x"), { recursive: true });
    assert.equal(archiveRoot(wrapped), join(wrapped, "uv-x"));
    const flat = join(scratch, "flat");
    mkdirSync(flat);
    writeFileSync(join(flat, "uv.exe"), "x");
    writeFileSync(join(flat, "uvx.exe"), "x");
    assert.equal(archiveRoot(flat), flat);
  });
});
