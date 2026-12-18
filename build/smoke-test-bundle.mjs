#!/usr/bin/env node
/**
 * Smoke test of a freshly built installer: runs pi and uv from INSIDE the package.
 *
 * Role: a step of every matrix job of `.github/workflows/release.yml`, between "build" and "upload".
 * Staging pi/uv and mapping them into `bundle.resources` (steps 1 and 3) can each look right and still
 * ship a package where the binary is missing, not executable, lost its sidecar folders (`native/`,
 * `theme/`, `*.wasm`) or was mangled by the bundler or a signing step. The only honest check is to take
 * the finished installer, open it the way a user would, and run what is inside it:
 *   - macOS: mount the .dmg read-only and use the .app inside;
 *   - Linux: unpack the .deb with `dpkg-deb -x` and the AppImage with `--appimage-extract` (no FUSE
 *     needed, which matters in the arm64 container);
 *   - Windows: run the NSIS installer silently, per user (no administrator, nothing in Program Files).
 * Then `pi --version` must equal the version pinned in `pi/version.json`, `uv --version` the one in
 * `build/uv-version.json`, and `THIRD_PARTY_NOTICES.txt` must be shipped next to them.
 *
 * pi is always started with `PI_OFFLINE=1` (project rule: it must never contact pi.dev), also here.
 *
 * Usage: node build/smoke-test-bundle.mjs --target <rust triple> [--bundle-dir <dir>]
 * Exit code 1 on the first problem, with the reason on stderr. Must run on the platform of the target
 * (the matrix builds natively; cross-OS use is rejected rather than silently skipped).
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { defaultBundleDir, expectedKinds, findInstaller } from "./collect-installers.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** OS that can open the installers of a target (the smoke test executes what it unpacks). */
export function hostFor(target) {
  if (target.endsWith("-apple-darwin")) return "darwin";
  if (target.endsWith("-pc-windows-msvc")) return "win32";
  if (target.endsWith("-unknown-linux-gnu")) return "linux";
  throw new Error(`unsupported target "${target}"`);
}

/**
 * Finds the folder that holds the shipped sidecars: the directory containing `pi/pi[.exe]`.
 * Searched recursively because each installer format nests resources differently
 * (`Contents/Resources/` in an .app, `usr/lib/<product>/` in a deb, the install dir on Windows).
 * @param {string} root directory to search (an unpacked package)
 * @returns {string|null} the directory containing `pi/` and `uv/`, or null
 */
export function findResourceRoot(root) {
  const exe = process.platform === "win32" ? "pi.exe" : "pi";
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue; // unreadable system folder inside an install dir: not where our files are
    }
    for (const e of entries) {
      const full = join(dir, e.name);
      // `pi/pi` must be a file inside a folder called "pi"; its parent is the resource root.
      if (e.isDirectory() && e.name === "pi" && existsSync(join(full, exe)) && statSync(join(full, exe)).isFile()) {
        return dirname(full);
      }
      if (e.isDirectory() && !e.isSymbolicLink()) stack.push(full);
    }
  }
  return null;
}

/** Runs a binary and returns its trimmed stdout; throws with the output when it fails or hangs. */
function run(bin, args, env) {
  const r = spawnSync(bin, args, { encoding: "utf8", timeout: 60_000, env });
  if (r.error || r.status !== 0) {
    throw new Error(`${bin} ${args.join(" ")} failed (${r.error?.message ?? `exit ${r.status}`}): ${r.stdout}${r.stderr}`);
  }
  return r.stdout.trim();
}

/**
 * Checks the sidecars of an unpacked package.
 * @param {string} resourceRoot folder holding `pi/`, `uv/` and the notices
 * @param {{pi: string, uv: string}} expected pinned versions
 * @returns {string[]} problems found (empty = healthy)
 */
export function checkResources(resourceRoot, expected) {
  const problems = [];
  const win = process.platform === "win32";
  // PI_OFFLINE=1: project rule for every pi launch; the rest of the environment is kept so the
  // binaries find their runtime libraries exactly as a user's shell would provide them.
  const env = { ...process.env, PI_OFFLINE: "1" };

  try {
    const out = run(join(resourceRoot, "pi", win ? "pi.exe" : "pi"), ["--version"], env);
    if (!out.includes(expected.pi)) problems.push(`pi --version printed "${out}", expected ${expected.pi}`);
  } catch (e) {
    problems.push(e.message);
  }
  try {
    const out = run(join(resourceRoot, "uv", win ? "uv.exe" : "uv"), ["--version"], env);
    if (!out.startsWith(`uv ${expected.uv}`)) problems.push(`uv --version printed "${out}", expected uv ${expected.uv}`);
  } catch (e) {
    problems.push(e.message);
  }
  // pi loads these next to its executable at start-up; a bundler that drops them breaks pi only at runtime.
  for (const rel of ["pi/native", "pi/theme"]) {
    if (!existsSync(join(resourceRoot, rel))) problems.push(`missing ${rel} inside the package`);
  }
  if (!existsSync(join(resourceRoot, "THIRD_PARTY_NOTICES.txt"))) problems.push("THIRD_PARTY_NOTICES.txt is not shipped in the package");
  return problems;
}

/** Mounts the DMG, runs `fn(resourceRoot)` while mounted, and always detaches. */
function withDmg(dmg, fn) {
  const mount = mkdtempSync(join(tmpdir(), "aion-dmg-"));
  execFileSync("hdiutil", ["attach", "-nobrowse", "-readonly", "-noverify", "-mountpoint", mount, dmg], { stdio: "inherit" });
  try {
    return fn(mount);
  } finally {
    execFileSync("hdiutil", ["detach", "-force", mount], { stdio: "inherit" });
    rmSync(mount, { recursive: true, force: true });
  }
}

/** Runs the unpack step for the platform and returns the problems found. */
function smokeTest(target, bundleDir, expected) {
  const work = mkdtempSync(join(tmpdir(), "aion-smoke-"));
  const checkIn = (dir, what) => {
    const root = findResourceRoot(dir);
    return root ? checkResources(root, expected) : [`${what}: no pi/ folder found inside the package`];
  };
  try {
    const problems = [];
    for (const kind of expectedKinds(target)) {
      const installer = findInstaller(bundleDir, kind);
      if (!installer) {
        problems.push(`no ${kind} installer in ${bundleDir}`);
        continue;
      }
      console.error(`smoke test: ${kind} -> ${installer}`);
      if (kind === "dmg") {
        problems.push(...withDmg(installer, (mount) => checkIn(mount, "dmg")));
      } else if (kind === "deb") {
        const dest = join(work, "deb");
        execFileSync("dpkg-deb", ["-x", installer, dest], { stdio: "inherit" });
        problems.push(...checkIn(dest, "deb"));
      } else if (kind === "appimage") {
        // --appimage-extract unpacks to ./squashfs-root without mounting (no FUSE), so run it inside `work`.
        execFileSync("chmod", ["+x", installer]);
        execFileSync(installer, ["--appimage-extract"], { cwd: work, stdio: "ignore", env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: "1" } });
        problems.push(...checkIn(join(work, "squashfs-root"), "appimage"));
      } else if (kind === "nsis") {
        // NSIS silent switches: /S = no UI, /D = install dir (must be last, unquoted). installMode is
        // currentUser, so no elevation is needed; the dir is inside the temp folder, never Program Files.
        const dest = join(work, "install");
        const r = spawnSync(installer, ["/S", `/D=${dest}`], { encoding: "utf8", timeout: 300_000 });
        if (r.error || r.status !== 0) problems.push(`silent install failed (${r.error?.message ?? `exit ${r.status}`})`);
        else problems.push(...checkIn(dest, "nsis"));
      }
    }
    return problems;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

function main() {
  const argv = process.argv.slice(2);
  let target = null;
  let bundleDir = defaultBundleDir();
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--target") target = argv[++i];
    else if (argv[i] === "--bundle-dir") bundleDir = resolve(argv[++i]);
    else throw new Error(`unknown argument "${argv[i]}"`);
  }
  if (!target) throw new Error("--target <rust triple> is required");
  if (hostFor(target) !== process.platform) throw new Error(`target ${target} must be smoke-tested on ${hostFor(target)}, not ${process.platform}`);

  const expected = {
    pi: JSON.parse(readFileSync(join(ROOT, "pi", "version.json"), "utf8")).version,
    uv: JSON.parse(readFileSync(join(ROOT, "build", "uv-version.json"), "utf8")).version,
  };
  const problems = smokeTest(target, bundleDir, expected);
  if (problems.length) {
    for (const p of problems) console.error(`error: ${p}`);
    process.exit(1);
  }
  console.error(`smoke test passed: pi ${expected.pi} and uv ${expected.uv} run from inside the package`);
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
