#!/usr/bin/env node
/**
 * Generates `THIRD_PARTY_NOTICES`, the license notices that ship inside the AION Desktop installers.
 *
 * Role: MIT, BSD and Apache-2.0 all require the license text (and copyright line) to travel with
 * every binary distribution. `src-tauri/tauri.release.conf.json` bundles the generated file as
 * `THIRD_PARTY_NOTICES.txt`, so every installer carries it. Offline-friendly tools (cargo-about,
 * cargo-license) are not installed on the build machines, so this dependency-free script does the job
 * from data that is always there: `cargo metadata` (Rust crates) and `pnpm licenses` (npm packages).
 *
 * What it covers:
 *   - Rust crates the shell links, for ALL six supported targets (union), normal dependencies only;
 *   - npm packages of the UI (`ui`, production dependencies, which is what Vite bundles);
 *   - the executables shipped beside the app: pi (MIT) and uv (MIT OR Apache-2.0), whose archives
 *     carry no license file, so the texts live in `build/licenses/` (provenance in its README);
 *   - the AION_Agents chat-ui components copied into `ui/src` (Apache-2.0 + its NOTICE);
 *   - a disclosure of the things downloaded on the user's machine at first use and NOT distributed.
 *
 * Policy (CLAUDE.md, "Licenses"): the product is closed source, so only permissive licenses may be
 * shipped. Every package must satisfy the allow-list below; one that does not (GPL, LGPL, AGPL,
 * unknown) makes the script FAIL listing the offenders, so copyleft can never slip in unnoticed.
 * For "A OR B" the permissive alternative is the one we use. MPL-2.0 (file-level copyleft, fine
 * when unmodified) and OFL-1.1 (fonts) are allowed but printed under "attention" for a human look.
 *
 * Usage (run from anywhere; needs `cargo`, `pnpm install` done and network for `cargo fetch`):
 *   node build/gen-third-party-notices.mjs           # (re)write THIRD_PARTY_NOTICES
 *   node build/gen-third-party-notices.mjs --check   # exit 1 when the committed file is stale
 * The output is deterministic (sorted, no dates), so `--check` is a plain byte comparison.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUTPUT = join(ROOT, "THIRD_PARTY_NOTICES");

/** Rust targets the installers are built for (same list as `src-tauri/deny.toml`). */
export const RUST_TARGETS = [
  "x86_64-pc-windows-msvc",
  "aarch64-pc-windows-msvc",
  "x86_64-apple-darwin",
  "aarch64-apple-darwin",
  "x86_64-unknown-linux-gnu",
  "aarch64-unknown-linux-gnu",
];

/**
 * SPDX identifiers we may ship in a closed-source product. The first block mirrors
 * `src-tauri/deny.toml` (cargo-deny's allow list); the second adds what only npm packages use.
 */
export const ALLOWED = new Set([
  "MIT",
  "Apache-2.0",
  "Apache-2.0 WITH LLVM-exception",
  "BSD-2-Clause",
  "BSD-3-Clause",
  "ISC",
  "Zlib",
  "0BSD",
  "CC0-1.0",
  "MPL-2.0",
  "Unicode-3.0",
  "Unicode-DFS-2016",
  "BSL-1.0",
  "CDLA-Permissive-2.0",
  // npm only: public-domain style licenses and the font license of @fontsource/inter.
  "Unlicense",
  "MIT-0",
  "OFL-1.1",
  // DejaVu fonts, embedded in the PDFs of exported chats: free to bundle and embed, not to sell on their own.
  "Bitstream-Vera",
  // Permissive, like MIT (OSI approved, only asks to pass the license on): `sax`, inside pdfmake.
  "BlueOak-1.0.0",
]);

/** Allowed licenses that deserve a human look (file-level copyleft / font license). */
export const ATTENTION = new Set(["MPL-2.0", "OFL-1.1"]);

/**
 * SPDX id of the npm packages whose `package.json` only points at a license file. Each was read by hand; the
 * version is part of the key, so that an update is read again.
 */
const READ_LICENSES = {
  // LICENSE: Bitstream Vera and Arev terms (both permissive), DejaVu changes in the public domain.
  "dejavu-fonts-ttf@2.37.3": "Bitstream-Vera",
};

// ---------------------------------------------------------------------------------------------
// SPDX expressions
// ---------------------------------------------------------------------------------------------

/** Splits an SPDX expression into tokens: `(`, `)`, `AND`, `OR` and license ids (with `WITH`). */
function tokenize(expression) {
  // Old crates write "MIT/Apache-2.0" or "Unlicense/MIT": the slash means OR.
  const text = expression.replace(/\//g, " OR ").replace(/([()])/g, " $1 ");
  const words = text.split(/\s+/).filter(Boolean);
  const tokens = [];
  for (let i = 0; i < words.length; i++) {
    // "Apache-2.0 WITH LLVM-exception" is one license id, not an operator.
    if (words[i + 1] === "WITH" && words[i + 2]) {
      tokens.push(`${words[i]} WITH ${words[i + 2]}`);
      i += 2;
    } else {
      tokens.push(words[i]);
    }
  }
  return tokens;
}

/**
 * Evaluates an SPDX expression against the allow-list.
 * AND needs both sides allowed; OR needs one side allowed (the first allowed one is "chosen").
 * @returns {{ok: boolean, used: string[]}} `used` lists the licenses we rely on (for the attention
 *   report and for the notice header); empty when not ok.
 */
export function evaluateLicense(expression, allowed = ALLOWED) {
  const tokens = tokenize(expression);
  let pos = 0;
  const parseOr = () => {
    let result = parseAnd();
    while (tokens[pos] === "OR") {
      pos++;
      const rhs = parseAnd();
      // Keep the first permissive alternative; a failed left side is replaced by the right one, and
      // an alternative needing a "look at this" license (MPL, OFL) gives way to a plain permissive one.
      const needsLook = (r) => r.used.some((l) => ATTENTION.has(l));
      if (!result.ok || (rhs.ok && needsLook(result) && !needsLook(rhs))) result = rhs;
    }
    return result;
  };
  const parseAnd = () => {
    let result = parseAtom();
    while (tokens[pos] === "AND") {
      pos++;
      const rhs = parseAtom();
      result = { ok: result.ok && rhs.ok, used: result.ok && rhs.ok ? [...result.used, ...rhs.used] : [] };
    }
    return result;
  };
  const parseAtom = () => {
    const token = tokens[pos++];
    if (token === "(") {
      const inner = parseOr();
      pos++; // the closing parenthesis
      return inner;
    }
    if (token === undefined || token === ")" || token === "AND" || token === "OR") return { ok: false, used: [] };
    return allowed.has(token) ? { ok: true, used: [token] } : { ok: false, used: [] };
  };
  const result = parseOr();
  // Trailing garbage means the expression was not understood: treat as not allowed.
  return pos === tokens.length ? result : { ok: false, used: [] };
}

// ---------------------------------------------------------------------------------------------
// License text discovery
// ---------------------------------------------------------------------------------------------

/** Top-level files that hold a license or a NOTICE (LICENSE, LICENSE-MIT, COPYING.txt, NOTICE...). */
const LICENSE_FILE = /^(licen[cs]e|copying|unlicen[cs]e|notice)([-_.].*)?$/i;

/** Returns the license/notice files directly inside `dir`, sorted by name. Never recurses. */
export function findLicenseFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => LICENSE_FILE.test(name) && statSync(join(dir, name)).isFile())
    .sort();
}

/** Normalizes a text so identical licenses compare equal across OSes: LF endings, no trailing blanks. */
export function normalizeText(text) {
  return text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/^\n+/, "").replace(/\n+$/, "");
}

/** Reads and normalizes the license files of a package folder; `[]` when it ships none. */
function readLicenseTexts(dir) {
  return findLicenseFiles(dir).map((name) => normalizeText(readFileSync(join(dir, name), "utf8")));
}

// ---------------------------------------------------------------------------------------------
// Collecting packages
// ---------------------------------------------------------------------------------------------

/** Runs a command and returns stdout; throws with the stderr on failure (never prints secrets: none involved). */
function run(command, args, options = {}) {
  const r = spawnSync(command, args, { encoding: "utf8", maxBuffer: 512 * 1024 * 1024, ...options });
  if (r.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed (exit ${r.status ?? r.error}):\n${r.stderr ?? ""}`);
  }
  return r.stdout;
}

/**
 * Packages a Rust target links: the normal (not build/dev) dependency closure of the shell crate,
 * taken from `cargo metadata --filter-platform` so Windows-only crates appear for Windows only.
 * @returns {Map<string, {name, version, license, dir}>} keyed by `name@version`
 */
function collectRustTarget(target) {
  const manifest = join(ROOT, "src-tauri", "Cargo.toml");
  const meta = JSON.parse(
    run("cargo", ["metadata", "--locked", "--format-version", "1", "--manifest-path", manifest, "--filter-platform", target]),
  );
  const byId = new Map(meta.packages.map((p) => [p.id, p]));
  const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
  const found = new Map();
  const stack = [meta.resolve.root];
  const seen = new Set();
  while (stack.length) {
    const id = stack.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    const pkg = byId.get(id);
    // Our own crate (no registry source) is not a third-party component.
    if (pkg.source) {
      found.set(`${pkg.name}@${pkg.version}`, {
        name: pkg.name,
        version: pkg.version,
        license: pkg.license ?? "",
        dir: dirname(pkg.manifest_path),
        // Shown for packages that ship no license file, so the copyright holder can be found.
        by: (pkg.authors ?? []).join(", "),
        url: pkg.repository ?? pkg.homepage ?? `https://crates.io/crates/${pkg.name}`,
      });
    }
    for (const dep of nodes.get(id).deps) {
      // dep_kinds with kind === null are normal dependencies; "build" and "dev" are not shipped.
      if (dep.dep_kinds.some((k) => k.kind === null)) stack.push(dep.pkg);
    }
  }
  return found;
}

/** Union of the Rust packages over every supported target. */
function collectRust() {
  const all = new Map();
  for (const target of RUST_TARGETS) {
    for (const [key, pkg] of collectRustTarget(target)) all.set(key, pkg);
  }
  return [...all.values()];
}

/** Production npm packages of the UI workspace (what Vite bundles), via `pnpm licenses`. */
function collectNpm() {
  const out = JSON.parse(run("pnpm", ["--filter", "ui", "licenses", "list", "--prod", "--json"], { cwd: ROOT }));
  const packages = [];
  for (const [license, entries] of Object.entries(out)) {
    for (const entry of entries) {
      entry.versions.forEach((version, i) => {
        packages.push({
          name: entry.name,
          version,
          license: READ_LICENSES[`${entry.name}@${version}`] ?? license,
          dir: entry.paths[i],
          by: entry.author ?? "",
          url: entry.homepage ?? `https://www.npmjs.com/package/${entry.name}`,
        });
      });
    }
  }
  return packages;
}

// ---------------------------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------------------------

const RULE = "=".repeat(78);

/** Reads a committed license text from `build/licenses/`. */
function committed(name) {
  return normalizeText(readFileSync(join(ROOT, "build", "licenses", name), "utf8"));
}

/** Version string pinned in a manifest such as `pi/version.json`. */
function manifestVersion(path) {
  return JSON.parse(readFileSync(join(ROOT, path), "utf8")).version;
}

/** The PDF extractor pins (`pymupdf4llm==0.3.4`, ...) as written in extract.rs, so they cannot drift. */
function pdfPins() {
  const source = readFileSync(join(ROOT, "src-tauri", "src", "extract.rs"), "utf8");
  const pin = (name) => source.match(new RegExp(`"(${name}==[0-9.]+)"`))?.[1] ?? `${name} (pinned in extract.rs)`;
  return [pin("pymupdf4llm"), pin("pymupdf")];
}

/**
 * Components that are not in a package manager: executables and copied sources. Each lists the texts
 * kept in `build/licenses/`. Versions come from the manifests that pin the binaries.
 */
function fixedComponents() {
  return [
    {
      name: `pi ${manifestVersion("pi/version.json")} (coding agent runtime, executable shipped beside the app)`,
      license: "MIT",
      source: "https://github.com/earendil-works/pi",
      texts: [committed("pi-LICENSE")],
    },
    {
      name: `uv ${manifestVersion("build/uv-version.json")} (Python package runner, executable shipped beside the app)`,
      license: "MIT OR Apache-2.0",
      source: "https://github.com/astral-sh/uv",
      note:
        "uv is built from many Rust crates that are linked into its executable; their licenses are listed\n" +
        "in the uv repository (Cargo.lock and the license of each crate). uv's own release archives contain\n" +
        "no license file, so the two license texts below are taken from the uv repository at the shipped tag.",
      texts: [committed("uv-LICENSE-MIT"), committed("uv-LICENSE-APACHE")],
    },
    {
      name: "AION_Agents chat-ui components (React components copied into the UI of this app)",
      license: "Apache-2.0",
      source: "https://github.com/AION-by-ASA-Computer/AION_Agents (tag v2.0.0)",
      texts: [committed("aion-agents-LICENSE"), committed("aion-agents-NOTICE")],
    },
  ];
}

/** Section describing software that is fetched on the user's machine and is not part of the installer. */
function runtimeDownloads() {
  const [pymupdf4llm, pymupdf] = pdfPins();
  return [
    `PDF text extraction: the first time a PDF is attached, uv downloads ${pymupdf4llm} and ${pymupdf}`,
    "into the user's per-app cache (never into the installer). They are licensed AGPL-3.0 (with a",
    "commercial option from Artifex). They run as a separate process and are not linked into this app.",
    "The project owner has this open as a licensing decision before external distribution (see docs).",
    "",
    "Local models: when the user chooses so, the app downloads llama.cpp (MIT, installed by the app)",
    "and the models the user picks. Strata and oMLX are separate products that the user installs",
    "themselves; they are not distributed by this app.",
  ].join("\n");
}

/**
 * Groups packages by identical license text so each text appears once, followed by the packages
 * that use it. Packages without any shipped license text are listed under a fallback line.
 * @returns {string} the rendered section
 */
export function renderPackages(packages) {
  const byText = new Map(); // normalized text -> packages
  const textless = [];
  for (const pkg of packages) {
    if (!pkg.texts.length) {
      textless.push(pkg);
      continue;
    }
    // One entry per distinct text of the package (LICENSE-MIT and LICENSE-APACHE are two texts).
    for (const text of new Set(pkg.texts)) {
      if (!byText.has(text)) byText.set(text, []);
      byText.get(text).push(pkg);
    }
  }
  const label = (p) => `${p.name} ${p.version} (${p.license || "license not declared"})`;
  // Order groups by their first package so the output does not depend on map insertion order.
  const groups = [...byText.entries()].map(([text, pkgs]) => ({
    text,
    pkgs: pkgs.sort((a, b) => label(a).localeCompare(label(b))),
  }));
  groups.sort((a, b) => label(a.pkgs[0]).localeCompare(label(b.pkgs[0])));

  const parts = groups.map(({ text, pkgs }) => `${pkgs.map(label).join("\n")}\n\n${text}`);
  if (textless.length) {
    parts.push(
      "The following packages declare the license shown but ship no license file of their own. The\n" +
        "declared SPDX license applies (text: https://spdx.org/licenses/); the copyright holder is the\n" +
        "author named below or in the project at the given address:\n\n" +
        textless
          .sort((a, b) => label(a).localeCompare(label(b)))
          .map((p) => `${label(p)}${p.by ? ` - ${p.by}` : ""} - ${p.url}`)
          .join("\n"),
    );
  }
  return parts.join(`\n\n${"-".repeat(78)}\n\n`);
}

/** Builds the whole file from already-collected data; pure, so the tests can call it. */
export function renderNotices({ fixed, runtimeText, rust, npm, mplSources = [] }) {
  const sections = [
    [
      "THIRD-PARTY NOTICES",
      "AION Desktop includes the third-party software listed below. Each component is used under\n" +
        "the license shown; the license texts follow. This file is generated by build/gen-third-party-notices.mjs\n" +
        "from Cargo.lock, pnpm-lock.yaml and the files in build/licenses/. Do not edit it by hand.",
    ],
    [
      "1. Programs shipped with the app and copied sources",
      fixed
        .map((c) => `${c.name}\nLicense: ${c.license}\nSource: ${c.source}\n${c.note ? `\n${c.note}\n` : ""}\n${c.texts.join("\n\n")}`)
        .join(`\n\n${"-".repeat(78)}\n\n`),
    ],
    [`2. Rust crates (${rust.length})`, renderPackages(rust)],
    [`3. npm packages of the user interface (${npm.length})`, renderPackages(npm)],
    [
      "4. Source code of MPL-2.0 components",
      "The components below are licensed under the Mozilla Public License 2.0 and are used UNMODIFIED.\n" +
        "Their source code is available from the address shown (MPL-2.0 section 3.2); the license text is\n" +
        "included in section 2 or 3 above.\n\n" +
        (mplSources.length ? mplSources.join("\n") : "(none)"),
    ],
    ["5. Downloaded on the user's machine at first use (not part of the installer)", runtimeText],
  ];
  return sections.map(([title, body]) => `${RULE}\n${title}\n${RULE}\n\n${body}`).join("\n\n") + "\n";
}

// ---------------------------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------------------------

/**
 * Attaches the license texts to each package and splits them into allowed / rejected.
 * @returns {{accepted: object[], rejected: object[], attention: Map<string, string[]>}}
 */
function vet(packages) {
  const accepted = [];
  const rejected = [];
  const attention = new Map();
  for (const pkg of packages) {
    const verdict = pkg.license ? evaluateLicense(pkg.license) : { ok: false, used: [] };
    if (!verdict.ok) {
      rejected.push(pkg);
      continue;
    }
    accepted.push({ ...pkg, texts: readLicenseTexts(pkg.dir) });
    for (const used of verdict.used.filter((l) => ATTENTION.has(l))) {
      if (!attention.has(used)) attention.set(used, []);
      attention.get(used).push(`${pkg.name}@${pkg.version} (${pkg.url})`);
    }
  }
  const byKey = (a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`);
  return { accepted: accepted.sort(byKey), rejected: rejected.sort(byKey), attention };
}

function main() {
  const check = process.argv.includes("--check");
  // Make sure every crate source (including Windows-only ones) is on disk so its license can be read.
  run("cargo", ["fetch", "--locked", "--manifest-path", join(ROOT, "src-tauri", "Cargo.toml")]);

  const rust = vet(collectRust());
  const npm = vet(collectNpm());
  const rejected = [...rust.rejected, ...npm.rejected];
  if (rejected.length) {
    console.error("error: packages whose license is not on the permissive allow-list (closed-source product):");
    for (const p of rejected) console.error(`  - ${p.name}@${p.version}: ${p.license || "(no license declared)"}`);
    console.error("Remove the dependency, or review the license and extend ALLOWED in this script on purpose.");
    process.exit(1);
  }

  const text = renderNotices({
    fixed: fixedComponents(),
    runtimeText: runtimeDownloads(),
    rust: rust.accepted,
    npm: npm.accepted,
    mplSources: [...(rust.attention.get("MPL-2.0") ?? []), ...(npm.attention.get("MPL-2.0") ?? [])].sort(),
  });
  const digest = createHash("sha256").update(text).digest("hex").slice(0, 16);
  for (const [license, names] of [...rust.attention, ...npm.attention]) {
    console.log(`attention: ${license}: ${names.join(", ")}`);
  }
  const missing = [...rust.accepted, ...npm.accepted].filter((p) => !p.texts.length);
  console.log(`${rust.accepted.length} crates, ${npm.accepted.length} npm packages, ${missing.length} without a license file (sha256 ${digest})`);

  if (check) {
    const current = existsSync(OUTPUT) ? readFileSync(OUTPUT, "utf8") : "";
    if (current !== text) {
      console.error("THIRD_PARTY_NOTICES is stale: run `node build/gen-third-party-notices.mjs` and commit it.");
      process.exit(1);
    }
    console.log("THIRD_PARTY_NOTICES is up to date");
  } else {
    writeFileSync(OUTPUT, text);
    console.log(`wrote ${OUTPUT} (${text.length} bytes)`);
  }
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
