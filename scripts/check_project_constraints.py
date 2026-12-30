#!/usr/bin/env python3
"""Enforce the hard project constraints of CLAUDE.md in CI.

Role: this script is the "Project Constraints" job of .github/workflows/ci.yml.
Rules that are easy to break by accident (and expensive to discover later, e.g.
an AGPL dependency shipped in a closed-source product) are checked mechanically
instead of relying on review alone.

Checks (each maps to a rule in CLAUDE.md):
  1. vendor/aion-agent is a pinned submodule: only its gitlink is tracked, never
     files from inside it (the public repo is read-only).
  2. pi is the official binary: every platform in pi/version.json has a pinned
     sha256, and no code calls `pi update`.
  3. pi is always spawned offline: any source file that launches `pi --mode`
     must set PI_OFFLINE.
  4. No secrets tracked: .env*, keys, certificates and pi's auth.json.
  5. No forbidden dependencies (AGPL / proprietary) in manifests or lockfiles,
     and no proprietary skills directory. (pymupdf/pymupdf4llm are allowed only for the
     PDF extractor, see check 6; pymupdf_layout never.)
  6. The PDF extractor stays on its pinned pymupdf4llm/pymupdf versions (the
     same in extract.rs and extract_pdf.py), never references pymupdf_layout,
     and build/uv-version.json pins uv with a sha256 for all six platforms.
  7. Workflows are hardened: every third-party action is pinned by a full
     40-character commit SHA, and the release workflow grants no write
     permission at workflow level (only its publishing job may write).
  8. In-app updates are wired safely: the updater (endpoint, public key,
     signed artifacts) is configured ONLY in tauri.release.conf.json, never in
     the dev tauri.conf.json, and its endpoint is https on this repository.

Usage: python3 scripts/check_project_constraints.py   (run from anywhere in the repo)
Exit code 0 = all checks passed, 1 = at least one violation (printed on stderr).
"""

from __future__ import annotations

import json
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(
    subprocess.run(
        ["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True, check=True
    ).stdout.strip()
)

# Directories whose code can spawn processes or call pi; docs are excluded on
# purpose because they legitimately mention forbidden things ("never use pi update").
CODE_DIRS = ("src-tauri/src", "ui/src", "pi/extensions", "build", "scripts", ".github/workflows", "python")

# Packages banned by the licensing constraint (AGPL or commercial). Matched as
# whole dependency names in manifests/lockfiles, case-insensitive.
# pymupdf and pymupdf4llm are on the list on purpose even though CLAUDE.md allows them for ONE
# use: the PDF-upload extractor (python/aion_extract/, src-tauri/src/extract.rs), which fetches
# them with `uv run --with <pkg>==<version>` at first use. That use never appears in a manifest or
# lockfile, so listing them here still blocks every other way of depending on them (a
# pyproject.toml, package.json, Cargo.toml...), while check_pdf_extractor_pins() below enforces
# the exact versions of the one allowed use. pymupdf_layout is forbidden everywhere, no exception.
# Open licence decision (AGPL vs. a public repo without LICENSE): docs/architettura.md,
# "Decisione aperta: licenza del progetto e pymupdf".
FORBIDDEN_PACKAGES = ("pymupdf", "pymupdf4llm", "pymupdf-layout", "poppler", "unsloth")

MANIFEST_NAMES = (
    "package.json",
    "pnpm-lock.yaml",
    "Cargo.toml",
    "Cargo.lock",
    "pyproject.toml",
    "uv.lock",
)
# requirements*.txt can have any suffix, handled by pattern below.
MANIFEST_PATTERN = re.compile(r"(^|/)requirements[^/]*\.txt$")

SECRET_PATTERNS = (
    re.compile(r"(^|/)\.env(\..+)?$"),
    re.compile(r"\.(pem|key|p12|pfx)$"),
    re.compile(r"(^|/)auth\.json$"),
)
# Files that must stay tracked even though they look like secrets.
SECRET_ALLOWLIST = (".env.example",)

errors: list[str] = []


def fail(message: str) -> None:
    """Record a violation; all checks run so the developer sees every problem at once."""
    errors.append(message)


def tracked_files() -> list[str]:
    """Return every path tracked by git (submodule contents are never listed)."""
    out = subprocess.run(
        ["git", "ls-files", "-z"], cwd=REPO, capture_output=True, text=True, check=True
    ).stdout
    return [p for p in out.split("\0") if p]


def check_vendor_readonly(files: list[str]) -> None:
    """Only the gitlink of vendor/aion-agent may be tracked, never files inside it."""
    stage = subprocess.run(
        ["git", "ls-files", "-s", "vendor"], cwd=REPO, capture_output=True, text=True, check=True
    ).stdout.splitlines()
    for line in stage:
        mode, path = line.split()[0], line.split("\t", 1)[1]
        if mode != "160000":
            fail(f"vendor/ must contain only the pinned submodule, found tracked file: {path}")
    if not any(line.startswith("160000") for line in stage):
        fail("vendor/aion-agent submodule gitlink is missing")


def check_pi_pinned() -> None:
    """Every pi binary must have a sha256 so downloads can be hash-checked."""
    version = json.loads((REPO / "pi/version.json").read_text())
    if not re.fullmatch(r"\d+\.\d+\.\d+", version.get("version", "")):
        fail("pi/version.json: 'version' must be an exact x.y.z version (no ranges)")
    for platform, info in version.get("binaries", {}).items():
        if not re.fullmatch(r"[0-9a-f]{64}", info.get("sha256", "")):
            fail(f"pi/version.json: binary '{platform}' has no valid sha256")
    if not version.get("binaries"):
        fail("pi/version.json: no binaries listed")


def check_code_rules(files: list[str]) -> None:
    """`pi update` is forbidden and every pi spawn must set PI_OFFLINE."""
    for rel in files:
        if not rel.startswith(CODE_DIRS):
            continue
        # This script describes the forbidden patterns, do not flag itself.
        if rel == "scripts/check_project_constraints.py":
            continue
        try:
            text = (REPO / rel).read_text(encoding="utf-8")
        except (UnicodeDecodeError, FileNotFoundError):
            continue  # binary file or submodule path
        if re.search(r"\bpi\s+update\b", text):
            fail(f"{rel}: 'pi update' must never be used (pi is pinned in pi/version.json)")
        # A spawn of `pi --mode ...` (rpc/json/print) without PI_OFFLINE would let pi
        # contact pi.dev for update checks.
        if re.search(r"""["']--mode["']""", text) and "PI_OFFLINE" not in text:
            fail(f"{rel}: launches pi (--mode) but never sets PI_OFFLINE=1")


def check_no_secrets(files: list[str]) -> None:
    """Secrets live only in the OS keychain, never in tracked files."""
    for rel in files:
        if rel.endswith(SECRET_ALLOWLIST):
            continue
        if any(p.search(rel) for p in SECRET_PATTERNS):
            fail(f"{rel}: looks like a secret/credential file and must not be tracked")


def check_forbidden_dependencies(files: list[str]) -> None:
    """Closed-source product: no AGPL/proprietary packages in any manifest."""
    name_re = re.compile(
        r"""(?<![\w.-])(%s)(?![\w-])""" % "|".join(re.escape(p) for p in FORBIDDEN_PACKAGES),
        re.IGNORECASE,
    )
    for rel in files:
        base = rel.rsplit("/", 1)[-1]
        if base not in MANIFEST_NAMES and not MANIFEST_PATTERN.search(rel):
            continue
        for lineno, line in enumerate((REPO / rel).read_text(errors="ignore").splitlines(), 1):
            # Comments may explain *why* a package is banned; only real entries count.
            if line.lstrip().startswith(("#", "//")):
                continue
            match = name_re.search(line)
            if match:
                fail(f"{rel}:{lineno}: forbidden dependency '{match.group(1)}' (license constraint)")
    for rel in files:
        if "config_proprietary" in rel:
            fail(f"{rel}: skills from AION_Agents config_proprietary/ cannot be used")


# Exact versions of the PDF extractor packages (see src-tauri/src/extract.rs for why):
# pymupdf4llm 0.3.4 is the last release without the mandatory, non-commercial pymupdf_layout.
PDF_PINS = {"pymupdf4llm": "0.3.4", "pymupdf": "1.28.2"}
# Exact versions of the Office extractor packages (extract.rs and extract_office.py must agree).
OFFICE_PINS = {"mammoth": "1.13.1", "markdownify": "1.2.4", "openpyxl": "3.1.5", "python-pptx": "1.0.2"}
# The six platforms the installer supports, as keys of pi/version.json and build/uv-version.json.
PLATFORMS = ("darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64", "windows-arm64", "windows-x64")


def check_pdf_extractor_pins(files: list[str]) -> None:
    """Keep the PDF extractor on the validated, licence-safe package versions.

    Rust (uv arguments) and Python (fallback guard) must both carry the exact pins, and
    pymupdf_layout must never be imported or listed as a dependency. Mentions in prose
    (READMEs that explain the exclusion) are fine.
    """
    rust = (REPO / "src-tauri/src/extract.rs").read_text(encoding="utf-8")
    script = (REPO / "python/aion_extract/extract_pdf.py").read_text(encoding="utf-8")
    for name, version in PDF_PINS.items():
        if f'"{name}=={version}"' not in rust:
            fail(f"src-tauri/src/extract.rs: {name} must be pinned to =={version}")
        if f'"{name}": "{version}"' not in script:
            fail(f"python/aion_extract/extract_pdf.py: PINNED must list {name} {version}")
    office = (REPO / "python/aion_extract/extract_office.py").read_text(encoding="utf-8")
    for name, version in OFFICE_PINS.items():
        if f'"{name}=={version}"' not in rust:
            fail(f"src-tauri/src/extract.rs: {name} must be pinned to =={version}")
        if f'"{name}": "{version}"' not in office:
            fail(f"python/aion_extract/extract_office.py: PINNED must list {name} {version}")
    # An unpinned `--with pymupdf4llm` (no ==) would pull the forbidden pymupdf_layout.
    if re.search(r"""["']pymupdf(4llm)?["']""", rust):
        fail("src-tauri/src/extract.rs: pymupdf/pymupdf4llm must always carry an exact ==version")
    # In source files only real uses count (an import, or a quoted package spec); docstrings and
    # comments that explain the exclusion are fine. In manifests any non-comment mention counts.
    layout_use = re.compile(
        r"""(import|from)\s+pymupdf_layout|["']pymupdf[_-]layout[=<>~!"' \[]""", re.IGNORECASE
    )
    layout_any = re.compile(r"pymupdf[_-]layout", re.IGNORECASE)
    for rel in files:
        if rel == "scripts/check_project_constraints.py":
            continue
        is_source = rel == "src-tauri/src/extract.rs" or (rel.startswith("python/") and rel.endswith(".py"))
        is_manifest = rel.rsplit("/", 1)[-1] in MANIFEST_NAMES or MANIFEST_PATTERN.search(rel)
        if not (is_source or is_manifest):
            continue
        pattern = layout_use if is_source else layout_any
        for lineno, line in enumerate((REPO / rel).read_text(errors="ignore").splitlines(), 1):
            if line.lstrip().startswith(("#", "//")):
                continue
            if pattern.search(line):
                fail(f"{rel}:{lineno}: pymupdf_layout must never be used (licence constraint)")

    uv = json.loads((REPO / "build/uv-version.json").read_text())
    if not re.fullmatch(r"\d+\.\d+\.\d+", uv.get("version", "")):
        fail("build/uv-version.json: 'version' must be an exact x.y.z version (no ranges)")
    for platform in PLATFORMS:
        info = uv.get("binaries", {}).get(platform, {})
        if not re.fullmatch(r"[0-9a-f]{64}", info.get("sha256", "")) or not info.get("size"):
            fail(f"build/uv-version.json: platform '{platform}' needs a valid sha256 and size")


# `uses: owner/repo@ref` (or owner/repo/path@ref); local actions (`./...`) and docker refs are not matched.
USES_RE = re.compile(r"^\s*(?:-\s+)?uses:\s*([\w.-]+/[\w./-]+)@(\S+)", re.MULTILINE)


def check_workflow_hardening(files: list[str]) -> None:
    """Supply-chain rules for GitHub Actions (public repository, release secrets).

    * Every `uses:` must reference a full commit SHA: a tag such as `@v4` can be moved by the
      action's owner, which in the release workflow would run attacker code next to the signing
      secrets. Dependabot keeps the SHAs current.
    * release.yml may only gain write access inside its publishing job: the workflow-level
      `permissions:` block (the one at column 0) must not contain any `: write`.
    """
    for rel in files:
        if not re.fullmatch(r"\.github/workflows/[^/]+\.ya?ml", rel):
            continue
        text = (REPO / rel).read_text(encoding="utf-8")
        for match in USES_RE.finditer(text):
            if not re.fullmatch(r"[0-9a-f]{40}", match.group(2)):
                fail(f"{rel}: action {match.group(1)}@{match.group(2)} must be pinned to a full commit SHA")
        if rel == ".github/workflows/release.yml":
            top = re.search(r"^permissions:\s*\n((?:[ \t]+.*\n|[ \t]*\n)+)", text, re.MULTILINE)
            if top is None:
                fail(f"{rel}: must declare a workflow-level 'permissions:' block (contents: read)")
            elif re.search(r":\s*write\b", top.group(1)):
                fail(f"{rel}: workflow-level permissions must be read-only; grant write only inside the publishing job")


def check_updater_config() -> None:
    """The in-app updater lives in the release config only, and talks only to our GitHub releases.

    * `tauri.conf.json` (dev, CI, `cargo check`) must not mention the updater: the plugin would need
      a public key there, and `createUpdaterArtifacts` would make every dev build demand the private key.
    * `tauri.release.conf.json` must declare exactly one https endpoint on this repository's
      `releases/latest/download/latest.json`, a `pubkey` entry (the value may still be the placeholder:
      `build/check-updater-config.mjs` blocks releases until the real key is pasted) and
      `bundle.createUpdaterArtifacts: true`.
    Capabilities must not grant `updater:*`: the UI may only use the shell's own `update_*` commands,
    which refuse to install while a turn is running.
    """
    dev = json.loads((REPO / "src-tauri/tauri.conf.json").read_text(encoding="utf-8"))
    if "updater" in dev.get("plugins", {}) or "createUpdaterArtifacts" in dev.get("bundle", {}):
        fail("src-tauri/tauri.conf.json: the updater belongs in tauri.release.conf.json only")

    release = json.loads((REPO / "src-tauri/tauri.release.conf.json").read_text(encoding="utf-8"))
    updater = release.get("plugins", {}).get("updater")
    if not isinstance(updater, dict):
        fail("tauri.release.conf.json: plugins.updater is missing")
        return
    if release.get("bundle", {}).get("createUpdaterArtifacts") is not True:
        fail("tauri.release.conf.json: bundle.createUpdaterArtifacts must be true")
    if not str(updater.get("pubkey", "")).strip():
        fail("tauri.release.conf.json: plugins.updater.pubkey must be set (placeholder until the key exists)")
    endpoints = updater.get("endpoints")
    if not (
        isinstance(endpoints, list)
        and len(endpoints) == 1
        and re.fullmatch(
            r"https://github\.com/[\w.-]+/[\w.-]+/releases/latest/download/latest\.json", str(endpoints[0])
        )
    ):
        fail("tauri.release.conf.json: plugins.updater.endpoints must be one https GitHub releases/latest/download/latest.json URL")

    for cap in (REPO / "src-tauri/capabilities").glob("*.json"):
        if "updater:" in cap.read_text(encoding="utf-8"):
            fail(f"{cap.relative_to(REPO)}: must not grant updater:* permissions (the shell's update_* commands are the only door)")


def main() -> int:
    files = tracked_files()
    check_vendor_readonly(files)
    check_pi_pinned()
    check_code_rules(files)
    check_no_secrets(files)
    check_forbidden_dependencies(files)
    check_pdf_extractor_pins(files)
    check_workflow_hardening(files)
    check_updater_config()

    if errors:
        print("Project constraint violations (see CLAUDE.md):", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1
    print(f"OK: project constraints satisfied ({len(files)} tracked files checked)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
