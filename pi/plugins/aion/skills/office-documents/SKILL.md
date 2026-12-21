---
name: office-documents
description: Read, create or change Word (.docx), Excel (.xlsx) and PowerPoint (.pptx) files of the user with Python, and put the result in place of the original with apply_file, which keeps a backup the user can restore. Use whenever the user asks to edit, fill, update, fix or rewrite an Office document, or to produce a new one.
---

# Office documents

Never change a document of the user in place. Work on a copy in your working folder, check it, then
let `apply_file` put it where it belongs: the original is saved first, the replacement is atomic,
and the user can take it back with one click ("Ripristina originale").

## 1. Read the original

- Your scripts already have `python-docx` (`import docx`), `openpyxl`, `python-pptx` (`import pptx`),
  `pandas`, `matplotlib`, `Pillow`, `markitdown` and `pypdfium2`. Run them with `python` from `bash`,
  never the system Python, and never install these again. Another package: `sandbox_install`.
- Write paths in Python as `C:/Users/...` (forward slashes).
- To understand a document quickly: `python -m markitdown "C:/Users/me/Offerta.docx"` prints its text.
- Before changing it, list what it contains that a library may not keep (see section 3).

## 2. Write the result in the working folder

Write the script and its output in the working folder (your current folder), for example
`edit_offerta.py` writing `Offerta.docx` there. Keep the same extension as the original. Open the
original read-only, never save over it.

- **Word**: `doc = docx.Document(path)`; change runs (`paragraph.runs`) rather than `paragraph.text`,
  which drops the formatting of the paragraph. Tables: `doc.tables`. Styles come from the document.
- **Excel**: `openpyxl.load_workbook(path)` keeps formulas; `data_only=True` reads the cached values but
  saving then throws the formulas away: never save a workbook opened with `data_only=True`. For
  `.xlsm` use `keep_vba=True` and keep the `.xlsm` extension. Large tables: `pandas`, but write back
  with openpyxl into the existing sheet, so the rest of the workbook survives.
- **PowerPoint**: `pptx.Presentation(path)`; change the text frames of existing shapes, keep the
  layouts of the template.
- A new document: first check once whether the destination exists (`ls` of that file). If it does,
  ask the user whether to replace it or which name to use: never invent `Name 2.docx` by yourself.
  Then build it in the working folder; `apply_file` creates the destination.

## 3. Fidelity: what the libraries lose

`openpyxl` and `python-docx` silently drop what they do not understand. Saving through them loses:

- Excel: charts, images, pivot tables, slicers, form controls, external links; macros of an `.xlsm`
  without `keep_vba=True`; some conditional formatting and data validation.
- Word: content controls and some fields, SmartArt, embedded objects; comments and tracked changes
  are kept only as raw XML.
- PowerPoint: charts and SmartArt are kept but cannot be edited; animations stay only if untouched.

When the document contains any of these, prefer a **targeted XML edit**: an OpenXML file is a ZIP.
Copy every entry of the original into a new ZIP in the working folder, changing only the XML part
you need (for example `word/document.xml` or `xl/worksheets/sheet1.xml`) with `zipfile` and a careful
string or `xml.etree` edit; `[Content_Types].xml` and the other parts stay byte for byte. If neither
way is safe, tell the user what would be lost and ask before going on.

## 4. Check the result

Open the generated file again with its library (it must load without errors) and verify the change:
the new text is there, formulas are still formulas, the number of sheets, slides, tables and images
is what it was. Compare with the original when in doubt. Fix and regenerate until it is right.

## 5. Apply it (once)

Call `apply_file` with `source` (the file in the working folder), `destination` (the user's file, with
its absolute path) and a `summary` of one or two sentences in the user's language saying what changed
(and what was lost, if anything). The user may be asked to approve and may choose "Salva come copia":
then the result is written as `Name (1).docx` next to the original, which stays as it was.

- "the original was modified after your file was generated": the user edited it meanwhile. Read it
  again, redo the change on the new version, call `apply_file` again.
- "open in another program": the user was asked to close it; if they refused, say where your file is.
- Never fall back to writing the destination directly with `write`, `bash` or a script.

When `apply_file` answers "Created …", "Replaced …" or "Saved as a copy …", **the request is
fulfilled**: do not generate, apply or copy the document again, and do not check for it again (one
`ls` of the destination is enough if you want to confirm it). Write the final answer and stop:
which file was created or changed, where it is, and, for a replacement, that "Ripristina originale"
under the message puts the previous version back. The user's request stays the same during the
whole task: reading it again after a tool call is not a new request.
