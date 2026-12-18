/**
 * Tests for build/check-release-version.mjs (run by `pnpm test:sidecars` with the other build tests).
 * They cover the pure helpers with synthetic inputs, plus one run against the real repository files
 * so a version bump that desynchronises tauri.conf.json / Cargo.toml / Cargo.lock fails here too.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { cargoPackageVersion, checkVersions, lockVersion, readVersions } from "./check-release-version.mjs";

// Scenario: the [package] version is read even when dependency tables carry their own `version`.
test("cargoPackageVersion reads only the [package] table", () => {
  const toml = `[package]\nname = "x"\nversion = "1.2.3"\n\n[dependencies.foo]\nversion = "9.9.9"\n`;
  assert.equal(cargoPackageVersion(toml), "1.2.3");
  assert.equal(cargoPackageVersion(`[dependencies.foo]\nversion = "9.9.9"\n`), null);
});

// Scenario: Cargo.lock lookup is by exact package name (a prefix-sharing crate must not match).
test("lockVersion finds the entry of the named package", () => {
  const lock = `[[package]]\nname = "x-extra"\nversion = "0.0.1"\n\n[[package]]\nname = "x"\nversion = "1.2.3"\n`;
  assert.equal(lockVersion(lock, "x"), "1.2.3");
  assert.equal(lockVersion(lock, "missing"), null);
});

// Scenario: everything agrees, with and without a tag, in each accepted tag spelling.
test("checkVersions accepts matching versions", () => {
  const base = { tauri: "0.1.0", cargo: "0.1.0", lock: "0.1.0" };
  assert.deepEqual(checkVersions({ ...base, tag: null }), { version: "0.1.0", problems: [] });
  for (const tag of ["v0.1.0", "0.1.0", "refs/tags/v0.1.0"]) {
    assert.equal(checkVersions({ ...base, tag }).version, "0.1.0", tag);
  }
});

// Scenario: each kind of disagreement is reported and no version is returned.
test("checkVersions reports every mismatch", () => {
  const ok = { tauri: "0.1.0", cargo: "0.1.0", lock: "0.1.0", tag: "v0.1.0" };
  assert.match(checkVersions({ ...ok, tag: "v0.2.0" }).problems[0], /tag/);
  assert.match(checkVersions({ ...ok, cargo: "0.1.1" }).problems.join("\n"), /Cargo\.toml version 0\.1\.1/);
  assert.match(checkVersions({ ...ok, lock: "0.0.9" }).problems.join("\n"), /Cargo\.lock/);
  assert.match(checkVersions({ ...ok, lock: null }).problems.join("\n"), /Cargo\.lock/);
  assert.match(checkVersions({ ...ok, tauri: "latest", cargo: "latest", lock: "latest", tag: null }).problems[0], /semantic/);
  assert.equal(checkVersions({ ...ok, cargo: "0.1.1" }).version, null);
});

// Scenario: the repository as committed is internally consistent.
test("the repository versions agree", () => {
  const { problems } = checkVersions({ tag: null, ...readVersions() });
  assert.deepEqual(problems, []);
});
