/**
 * Tests for build/smoke-test-bundle.mjs: the package-layout logic, using fake resource folders with
 * tiny shell-script "binaries" (POSIX only; skipped on Windows, where the real NSIS smoke test in CI
 * is the check).
 */

import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { checkResources, findResourceRoot, hostFor } from "./smoke-test-bundle.mjs";

const posix = process.platform !== "win32";

/** Builds a fake package resource folder whose pi/uv print the given versions. */
function fakeResources(base, { pi = "1.10.0", uv = "uv 0.13.17 (fake)", notices = true, native = true } = {}) {
  const res = join(base, "deep", "nested", "Resources");
  for (const dir of ["pi", "uv"]) mkdirSync(join(res, dir), { recursive: true });
  if (native) mkdirSync(join(res, "pi", "native"));
  mkdirSync(join(res, "pi", "theme"));
  for (const [dir, out] of [["pi", pi], ["uv", uv]]) {
    // The fake pi also asserts PI_OFFLINE=1, like the real launch rule.
    const guard = dir === "pi" ? '[ "$PI_OFFLINE" = "1" ] || exit 9\n' : "";
    writeFileSync(join(res, dir, dir), `#!/bin/sh\n${guard}echo "${out}"\n`);
    chmodSync(join(res, dir, dir), 0o755);
  }
  if (notices) writeFileSync(join(res, "THIRD_PARTY_NOTICES.txt"), "notices");
  return res;
}

// Scenario: the resource root is found however deep the installer format nests it.
test("findResourceRoot locates the folder holding pi/", { skip: !posix }, () => {
  const base = mkdtempSync(join(tmpdir(), "smoke-"));
  try {
    const res = fakeResources(base);
    assert.equal(findResourceRoot(base), res);
    assert.equal(findResourceRoot(join(base, "deep", "nested", "Resources", "uv")), null);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// Scenario: a healthy package passes, and pi really ran with PI_OFFLINE=1.
test("checkResources accepts a healthy package", { skip: !posix }, () => {
  const base = mkdtempSync(join(tmpdir(), "smoke-"));
  try {
    assert.deepEqual(checkResources(fakeResources(base), { pi: "1.10.0", uv: "0.13.17" }), []);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// Scenario: wrong versions, missing sidecar folders and missing notices are each reported.
test("checkResources reports each defect", { skip: !posix }, () => {
  const base = mkdtempSync(join(tmpdir(), "smoke-"));
  try {
    const res = fakeResources(base, { pi: "1.9.0", uv: "uv 0.1.0", notices: false, native: false });
    const problems = checkResources(res, { pi: "1.10.0", uv: "0.13.17" }).join("\n");
    assert.match(problems, /pi --version printed "1\.9\.0"/);
    assert.match(problems, /uv --version printed/);
    assert.match(problems, /missing pi\/native/);
    assert.match(problems, /THIRD_PARTY_NOTICES/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

// Scenario: each target maps to the OS that can open its installers.
test("hostFor maps targets to operating systems", () => {
  assert.equal(hostFor("aarch64-apple-darwin"), "darwin");
  assert.equal(hostFor("x86_64-pc-windows-msvc"), "win32");
  assert.equal(hostFor("aarch64-unknown-linux-gnu"), "linux");
  assert.throws(() => hostFor("wasm32-unknown-unknown"), /unsupported/);
});
