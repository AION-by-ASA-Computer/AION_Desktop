"""PDF to Markdown extractor used by the desktop shell when a PDF is attached to a chat.

Role: pi's `read` tool cannot open a PDF, so on upload the shell runs this script, which turns the
PDF into a Markdown sidecar next to it (`<name>.pdf.md`) that the agent reads instead. It uses
pymupdf4llm (built on pymupdf), which keeps headings, lists and tables.

Licensing: pymupdf and pymupdf4llm are AGPL-3.0. Their use here is a deliberate project decision
(the repository is public); see python/aion_extract/README.md.

Pinned packages: only the exact versions in PINNED below are accepted. The shell runs this script
through `uv run --with pymupdf4llm==... --with pymupdf==...` (src-tauri/src/extract.rs, same
versions), but it can also run under a system Python that already has packages installed; the
guard makes that fallback refuse anything else (newer pymupdf4llm releases require `pymupdf_layout`,
which the project must not use). scripts/check_project_constraints.py keeps both places in sync.

Usage: extract_pdf.py <input.pdf> <output.md>
Exit codes: 0 ok, 2 bad arguments, 3 unreadable/encrypted PDF, 4 no text layer (scanned PDF),
5 the required packages are missing or not at the pinned versions.
Called by: src-tauri/src/extract.rs (the script is embedded in the binary and written to disk).
"""

import sys
from importlib import metadata

# Exact versions this extractor is validated with (see the module docstring).
PINNED = {"pymupdf4llm": "0.3.4", "pymupdf": "1.28.2"}


def pins_satisfied() -> bool:
    """True when every package in PINNED is installed at exactly the pinned version."""
    for name, wanted in PINNED.items():
        try:
            found = metadata.version(name)
        except metadata.PackageNotFoundError:
            print(f"{name} is not installed (need {wanted})", file=sys.stderr)
            return False
        if found != wanted:
            print(f"{name} {found} is installed, need exactly {wanted}", file=sys.stderr)
            return False
    return True


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: extract_pdf.py <input.pdf> <output.md>", file=sys.stderr)
        return 2
    src, dst = argv[1], argv[2]

    # Checked before importing so a wrong or missing package is a clear message, not a stack trace.
    if not pins_satisfied():
        return 5

    import pymupdf
    import pymupdf4llm

    try:
        doc = pymupdf.open(src)
        if doc.needs_pass:
            print("the PDF is password protected", file=sys.stderr)
            return 3
        # page_chunks keeps page boundaries, so the agent can cite "page N".
        chunks = pymupdf4llm.to_markdown(doc, page_chunks=True, show_progress=False)
    except Exception as exc:  # noqa: BLE001 - any parser failure is reported the same way
        print(f"cannot read the PDF: {exc}", file=sys.stderr)
        return 3

    parts = []
    for i, chunk in enumerate(chunks, start=1):
        text = (chunk.get("text") or "").strip()
        if text:
            parts.append(f"<!-- page {i} -->\n\n{text}")
    if not parts:
        # Nothing to read: likely a scan. OCR is out of scope; the shell tells the user.
        print("the PDF has no text layer (scanned document?)", file=sys.stderr)
        return 4

    with open(dst, "w", encoding="utf-8") as out:
        out.write("\n\n".join(parts) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
