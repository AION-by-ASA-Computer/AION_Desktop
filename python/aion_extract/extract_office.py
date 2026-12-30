"""Word, Excel and PowerPoint to Markdown extractor used by the desktop shell for chat attachments.

Role: pi's `read` tool cannot open these files (they are zip archives), so on upload the shell runs
this script, which writes a Markdown sidecar next to the file (`<name>.docx.md`) that the agent
reads instead. The original stays next to it, for when the user asks to change it.

What it keeps: Word headings, lists, links and tables; the cells of every Excel sheet (the values
the user sees, not the formulas); PowerPoint titles, texts, tables, chart data and speaker notes.
Pictures are left out. Old binary formats (.doc, .xls, .ppt) are not supported: no library with a
permissive licence reads them all.

Pinned packages, all under permissive licences (BSD / MIT): see PINNED. They are the libraries
MarkItDown itself uses, taken directly because MarkItDown also installs onnxruntime (tens of MB
that would only serve to guess file types we already know). The shell runs this script through
`uv run --with ...` with the same versions (src-tauri/src/extract.rs);
scripts/check_project_constraints.py keeps the two places in sync.

Usage: extract_office.py <input> <output.md>
Exit codes, the same as extract_pdf.py: 0 ok, 2 bad arguments, 3 unreadable or password-protected
file, 4 no text in it, 5 the required packages are missing or not at the pinned versions.
Called by: src-tauri/src/extract.rs (the script is embedded in the binary and written to disk).
"""

import datetime
import re
import sys
import zipfile
from importlib import metadata
from itertools import islice, zip_longest
from pathlib import Path

# Exact versions this extractor is validated with (see the module docstring).
PINNED = {"mammoth": "1.13.1", "markdownify": "1.2.4", "openpyxl": "3.1.5", "python-pptx": "1.0.2"}

# Rows and columns written for each Excel sheet. A longer sheet would fill the context of any model:
# the agent is told that rows are missing and can work on the original file with Python.
MAX_ROWS = 5000
MAX_COLUMNS = 100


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


def cell_text(value: object) -> str:
    """Text of a value inside a Markdown table: one line, with the column separator escaped."""
    if value is None:
        return ""
    if isinstance(value, datetime.datetime) and value.time() == datetime.time():
        # Excel stores a plain date as midnight of that day.
        value = value.date()
    return re.sub(r"\s*[\r\n\v]+\s*", " ", str(value)).strip().replace("|", "\\|")


def table(rows: list[list[object]]) -> str:
    """Markdown table whose first row is the header; empty rows and trailing empty columns go away."""
    texts = [[cell_text(v) for v in row] for row in rows]
    texts = [row for row in texts if any(row)]
    if not texts:
        return ""
    width = max(max(i for i, text in enumerate(row) if text) for row in texts) + 1
    lines = ["| " + " | ".join((row + [""] * width)[:width]) + " |" for row in texts]
    lines.insert(1, "|" + " --- |" * width)
    return "\n".join(lines)


def word(path: str) -> str:
    """A Word document, in reading order."""
    import mammoth
    from markdownify import markdownify

    with open(path, "rb") as f:
        # Without this, every picture would be written in the text as base64.
        html = mammoth.convert_to_html(f, convert_image=lambda _image: []).value
    # A `|` in the text would split the cell of a table; escaped, it reads the same everywhere.
    html = html.replace("|", "\\|")
    # Word does not say which row is the header: take the first, or Markdown shows an empty one.
    return markdownify(html, heading_style="ATX", bullets="-", table_infer_header=True)


def excel(path: str) -> str:
    """Every sheet of a workbook, as a table under the name of the sheet."""
    from openpyxl import load_workbook

    # The file holds both the formula and the value Excel last computed. Files written by a program
    # may lack the value: there the formula is better than an empty cell.
    values = load_workbook(path, read_only=True, data_only=True)
    formulas = load_workbook(path, read_only=True)
    parts = []
    for sheet in values.worksheets:
        source = formulas[sheet.title]
        for s in (sheet, source):
            # Some programs declare a wrong size of the sheet, which would hide its cells.
            s.reset_dimensions()
        rows = []
        pairs = zip_longest(
            sheet.iter_rows(max_col=MAX_COLUMNS, values_only=True),
            source.iter_rows(max_col=MAX_COLUMNS, values_only=True),
            fillvalue=(),
        )
        for shown, written in islice(pairs, MAX_ROWS + 1):
            rows.append([w if v is None else v for v, w in zip_longest(shown, written)])
        body = table(rows[:MAX_ROWS])
        if not body:
            continue
        hidden = "" if sheet.sheet_state == "visible" else " (hidden sheet)"
        parts.append(f"## {sheet.title}{hidden}\n\n{body}")
        if len(rows) > MAX_ROWS:
            parts.append(f"*Only the first {MAX_ROWS} rows are shown here: the original file has more.*")
    return "\n\n".join(parts)


def shape_texts(shapes) -> list[str]:
    """Texts of the shapes of a slide, from top to bottom, entering the groups."""
    parts = []
    # The file lists shapes in the order they were drawn, which is rarely the reading order.
    for shape in sorted(shapes, key=lambda s: (s.top or 0, s.left or 0)):
        if hasattr(shape, "shapes"):
            parts += shape_texts(shape.shapes)
        elif getattr(shape, "has_table", False) and shape.has_table:
            parts.append(table([[c.text for c in row.cells] for row in shape.table.rows]))
        elif getattr(shape, "has_chart", False) and shape.has_chart:
            parts.append(chart(shape.chart))
        elif shape.has_text_frame:
            parts.append(shape.text_frame.text.replace("\v", "\n").strip())
    return parts


def chart(source) -> str:
    """Data of a PowerPoint chart as a table; empty for the kinds without categories."""
    try:
        plot = source.plots[0]
        series = list(plot.series)
        rows = [["", *(s.name for s in series)]]
        rows += [list(row) for row in zip_longest(plot.categories, *(s.values for s in series))]
        return table(rows)
    except Exception:  # noqa: BLE001 - a chart the library cannot read must not lose the slide
        return ""


def powerpoint(path: str) -> str:
    """Every slide with text, with its number so that the agent can cite it."""
    from pptx import Presentation

    parts = []
    for number, slide in enumerate(Presentation(path).slides, start=1):
        title = slide.shapes.title
        name = cell_text(title.text_frame.text) if title is not None else ""
        others = [s for s in slide.shapes if title is None or s.shape_id != title.shape_id]
        texts = [t for t in shape_texts(others) if t]
        notes = slide.notes_slide.notes_text_frame if slide.has_notes_slide else None
        if notes is not None and notes.text.strip():
            texts.append(f"Notes: {notes.text.strip()}")
        if name or texts:
            parts.append("\n\n".join([f"## Slide {number}" + (f": {name}" if name else ""), *texts]))
    return "\n\n".join(parts)


# Converter of each supported extension (the `m` ones are the same files, with macros).
CONVERTERS = {
    ".docx": word,
    ".docm": word,
    ".xlsx": excel,
    ".xlsm": excel,
    ".pptx": powerpoint,
    ".pptm": powerpoint,
}


def main(argv: list[str]) -> int:
    if len(argv) != 3 or Path(argv[1]).suffix.lower() not in CONVERTERS:
        print("usage: extract_office.py <input.docx|xlsx|pptx> <output.md>", file=sys.stderr)
        return 2
    src, dst = argv[1], argv[2]

    # Checked before importing so a wrong or missing package is a clear message, not a stack trace.
    if not pins_satisfied():
        return 5

    # A password turns the file into another format; an old .doc renamed to .docx is not a zip either.
    if not zipfile.is_zipfile(src):
        print("not an Office file, or it is password protected", file=sys.stderr)
        return 3
    try:
        text = CONVERTERS[Path(src).suffix.lower()](src).strip()
    except Exception as exc:  # noqa: BLE001 - any parser failure is reported the same way
        print(f"cannot read the document: {exc}", file=sys.stderr)
        return 3
    if not text:
        print("the document has no text", file=sys.stderr)
        return 4

    with open(dst, "w", encoding="utf-8") as out:
        out.write(re.sub(r"\n{3,}", "\n\n", text) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
