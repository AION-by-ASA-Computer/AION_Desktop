"""PDF to Markdown extractor used by the desktop shell when a PDF is attached to a chat.

Role: pi's `read` tool cannot open a PDF, so on upload the shell runs this script, which turns the
PDF into a Markdown sidecar next to it (`<name>.pdf.md`) that the agent reads instead. It uses
pymupdf4llm (built on pymupdf), which keeps headings, lists and tables.

Licensing: pymupdf and pymupdf4llm are AGPL-3.0. Their use here is a deliberate project decision
(the repository is public); see python/aion_extract/README.md.

Usage: extract_pdf.py <input.pdf> <output.md>
Exit codes: 0 ok, 2 bad arguments, 3 unreadable/encrypted PDF, 4 no text layer (scanned PDF).
Called by: src-tauri/src/extract.rs (the script is embedded in the binary and written to disk).
"""

import sys


def main(argv: list[str]) -> int:
    if len(argv) != 3:
        print("usage: extract_pdf.py <input.pdf> <output.md>", file=sys.stderr)
        return 2
    src, dst = argv[1], argv[2]

    # Imported late so a missing package is reported as a clear message, not a stack trace.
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
