
## Code Comments (required)

Code written in this repository must be **well commented**, so that a reviewer
can understand the **purpose** of each piece of code without reverse-engineering
it. Comments explain *why* the code exists and *what it is for*, not just
*what* each line does.

- **Module / file header**: every new file (Python module, TS/TSX component,
  script, migration) starts with a short docstring/comment stating its purpose,
  its role in the system and who uses it (e.g. "Webhook receiver for Meta Cloud
  API: verifies signature, then hands messages to the dispatcher").
- **Functions, classes, components, endpoints**: a docstring (Python) or JSDoc
  (TS) describing the purpose, the meaning of non-obvious parameters and return
  values, side effects (DB writes, network calls, cache invalidation, emitted
  events) and when/by whom it is called.
- **Non-trivial blocks**: before a multi-step block, a one-line comment stating
  the intent of the step (e.g. "# Resolve the AION user linked to this phone
  number before creating the conversation").
- **Explain the why**: business rules, security decisions, workarounds,
  edge cases, ordering constraints, magic values and thresholds always get a
  comment with the reason (and a link to `docs/`, an issue or external docs
  when relevant).
- **No noise**: don't paraphrase obvious lines (`i += 1  # increment i`);
  prefer clear names plus a comment on the intent.
- **Keep them true**: when changing code, update or remove the comments that
  describe it; a stale comment is worse than none.
- **Language**: comments and docstrings in English, consistent with the rest
  of the codebase.
- Tests: each test (or test class) states which behaviour/scenario it covers.

## Project constraints

Reference: `docs/architettura.md`.

- **Public repo is read-only**: `vendor/aion-agent` (AION_Agents, pinned tag) is never modified, and nothing about
  AION Desktop (code, PRs, plans, secrets) is written to the public AION_Agents repository. Adaptations live in
  `ui/src/shims/` and `ui/src/backend/`.
- **pi is not modified**: it is the official binary at the exact version in `pi/version.json`, configured and
  extended only through extensions (`pi/extensions/`), skills and MCP config. Never use `pi update`.
- **Always set `PI_OFFLINE=1`** when spawning pi, so it never contacts `pi.dev`.
- **Secrets**: provider API keys and AION instance tokens live only in the OS keychain; never in files,
  `auth.json` or the WebView.
- **Licenses**: shipped or downloaded dependencies must be compatible with a closed-source product. Never use
  pymupdf-layout, poppler (pymupdf and pymupdf4llm are allowed ONLY for the PDF-upload extractor in
  `python/aion_extract/`, by explicit project decision: the repository is public), the skills in AION_Agents `config_proprietary/`, or code from
  Unsloth Studio `studio/` (AGPL).
- **No Python backend of AION** in the desktop: local AION features are pi extensions or Rust code in the shell.
