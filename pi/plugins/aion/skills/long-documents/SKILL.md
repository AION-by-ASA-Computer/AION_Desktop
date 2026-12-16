---
name: long-documents
description: Read, summarize or answer questions about a long document (many pages, large text or markdown file) by working through it in parts instead of loading it all at once. Use when a file is too big to read in one go.
---

# Long documents

Use this when the document is long enough that reading it whole would flood the context.

1. **Measure first.** Run `wc -l -c <file>` with `bash`. Under about 400 lines, just `read` it.
2. **Map the structure.** For text or markdown, list the headings: `grep -n '^#' <file>`. For other text, sample the start, the middle and the end with `read` using an offset and a limit.
3. **Read in parts.** Use `read` with an offset and a limit of roughly 200-300 lines. After each part, write down in your own notes (a few lines) what it contained and its line range. Do not paste the part back.
4. **Answer from the notes.** For a summary, build it from the per-part notes, in document order. For a question, use `grep -n -i '<term>' <file>` to find the relevant parts and read only those, with a few lines of context.
5. **Say what you covered.** State which parts you read, and anything you skipped, so the user can ask for more. Quote line numbers when you cite a passage.

If the file is a PDF or another binary format, ask the user for the extracted text, or check whether a text version already sits next to it (`find . -name '<name>*'`).
