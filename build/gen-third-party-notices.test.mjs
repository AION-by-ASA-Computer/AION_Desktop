/**
 * Tests for build/gen-third-party-notices.mjs (run with `pnpm test:sidecars`).
 *
 * They pin the license policy of a closed-source product: copyleft must be rejected, "A OR B" accepted
 * when one side is permissive, and the generated text must be deterministic. No cargo, pnpm or network
 * is needed: only the pure helpers are exercised.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { ALLOWED, evaluateLicense, findLicenseFiles, normalizeText, renderPackages } from "./gen-third-party-notices.mjs";

const scratch = mkdtempSync(join(tmpdir(), "aion-notices-test-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

describe("evaluateLicense", () => {
  it("accepts plain permissive licenses", () => {
    for (const id of ["MIT", "Apache-2.0", "BSD-3-Clause", "ISC", "Unicode-3.0"]) {
      assert.equal(evaluateLicense(id).ok, true, id);
    }
  });

  it("rejects copyleft and unknown licenses", () => {
    for (const id of ["GPL-3.0-only", "AGPL-3.0", "LGPL-2.1-or-later", "SSPL-1.0", "Proprietary", ""]) {
      assert.equal(evaluateLicense(id).ok, false, id);
    }
  });

  it("accepts an OR expression when one alternative is permissive, and uses that one", () => {
    const verdict = evaluateLicense("GPL-3.0-only OR MIT");
    assert.deepEqual(verdict, { ok: true, used: ["MIT"] });
  });

  it("requires every side of an AND expression", () => {
    assert.equal(evaluateLicense("MIT AND GPL-3.0-only").ok, false);
    assert.deepEqual(evaluateLicense("MIT AND ISC AND BSD-3-Clause").used, ["MIT", "ISC", "BSD-3-Clause"]);
  });

  it("understands the old slash form and parentheses", () => {
    assert.equal(evaluateLicense("MIT/Apache-2.0").ok, true);
    assert.equal(evaluateLicense("Unlicense/MIT").ok, true);
    assert.equal(evaluateLicense("(MIT OR Apache-2.0) AND Unicode-3.0").ok, true);
    assert.equal(evaluateLicense("(GPL-2.0-only OR AGPL-3.0) AND MIT").ok, false);
  });

  it("treats WITH as part of the license id", () => {
    assert.equal(evaluateLicense("Apache-2.0 WITH LLVM-exception").ok, true);
    assert.equal(evaluateLicense("GPL-2.0-only WITH Classpath-exception-2.0").ok, false);
  });

  it("prefers a plain permissive alternative over MPL-2.0 (dompurify: MPL-2.0 OR Apache-2.0)", () => {
    assert.deepEqual(evaluateLicense("MPL-2.0 OR Apache-2.0").used, ["Apache-2.0"]);
  });

  it("rejects an expression it cannot parse instead of guessing", () => {
    assert.equal(evaluateLicense("MIT OR").ok, false);
    assert.equal(evaluateLicense("MIT )").ok, false);
  });

  it("keeps the allow-list in step with cargo-deny's (src-tauri/deny.toml)", () => {
    for (const id of ["MIT", "Apache-2.0", "MPL-2.0", "Zlib", "CDLA-Permissive-2.0"]) assert.ok(ALLOWED.has(id), id);
    assert.ok(![...ALLOWED].some((id) => /GPL/.test(id)), "no GPL family license may be allowed");
  });
});

describe("license files", () => {
  it("finds LICENSE/NOTICE/COPYING variants only at the top level", () => {
    const dir = join(scratch, "pkg");
    mkdirSync(join(dir, "src"), { recursive: true });
    for (const name of ["LICENSE-MIT", "LICENSE-APACHE", "COPYING.txt", "NOTICE", "license.md", "README.md", "licenses-list.json"]) {
      writeFileSync(join(dir, name), "x");
    }
    writeFileSync(join(dir, "src", "LICENSE"), "nested");
    assert.deepEqual(findLicenseFiles(dir), ["COPYING.txt", "LICENSE-APACHE", "LICENSE-MIT", "NOTICE", "license.md"]);
  });

  it("returns nothing for a missing folder", () => {
    assert.deepEqual(findLicenseFiles(join(scratch, "does-not-exist")), []);
  });

  it("normalizes line endings and surrounding blank space so equal texts compare equal", () => {
    assert.equal(normalizeText("\r\nMIT License  \r\nline\r\n\r\n"), "MIT License\nline");
  });
});

describe("renderPackages", () => {
  const pkgs = [
    { name: "b", version: "1.0.0", license: "MIT", texts: ["MIT text"], by: "", url: "" },
    { name: "a", version: "2.0.0", license: "MIT", texts: ["MIT text"], by: "", url: "" },
    { name: "c", version: "3.0.0", license: "ISC", texts: [], by: "Ann", url: "https://example.test/c" },
  ];

  it("prints a shared license text once and lists every package that uses it", () => {
    const out = renderPackages(pkgs);
    assert.equal(out.split("MIT text").length - 1, 1);
    assert.ok(out.indexOf("a 2.0.0 (MIT)") < out.indexOf("b 1.0.0 (MIT)"), "packages are sorted");
  });

  it("names packages without a license file together with their author and address", () => {
    assert.match(renderPackages(pkgs), /c 3\.0\.0 \(ISC\) - Ann - https:\/\/example\.test\/c/);
  });

  it("is independent of the input order (deterministic output)", () => {
    assert.equal(renderPackages(pkgs), renderPackages([...pkgs].reverse()));
  });
});
