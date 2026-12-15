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
     and no proprietary skills directory.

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


def main() -> int:
    files = tracked_files()
    check_vendor_readonly(files)
    check_pi_pinned()
    check_code_rules(files)
    check_no_secrets(files)
    check_forbidden_dependencies(files)

    if errors:
        print("Project constraint violations (see CLAUDE.md):", file=sys.stderr)
        for e in errors:
            print(f"  - {e}", file=sys.stderr)
        return 1
    print(f"OK: project constraints satisfied ({len(files)} tracked files checked)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
