#!/usr/bin/env python3
"""Regenerates src-tauri/src/models/llama_archs.json: the model architectures a llama.cpp build can load.

Purpose: AION runs GGUF models with a pinned llama.cpp release (src-tauri/src/models/engine.json).
A GGUF whose `general.architecture` is not known to that build crashes the engine at load time
("unknown model architecture"). The shell therefore checks the architecture BEFORE downloading or
launching, using the list this script extracts from the build's own source (`src/llama-arch.cpp`,
table LLM_ARCH_NAMES), so the answer is exactly what the pinned build supports.

Run it whenever engine.json changes (a Rust test fails when the two disagree):

    python3 -I build/catalog/gen_llama_archs.py

The source file is only parsed as text; nothing downloaded here is executed.
"""

import json
import re
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ENGINE = ROOT / "src-tauri/src/models/engine.json"
OUT = ROOT / "src-tauri/src/models/llama_archs.json"


def main() -> None:
    pin = json.loads(ENGINE.read_text())
    url = f"https://raw.githubusercontent.com/{pin['repo']}/{pin['tag']}/src/llama-arch.cpp"
    with urllib.request.urlopen(url, timeout=60) as r:
        source = r.read().decode("utf-8", "replace")

    # The table is `{ LLM_ARCH_X, "name" },` entries inside `LLM_ARCH_NAMES = { ... };`.
    start = source.index("LLM_ARCH_NAMES")
    end = source.index("};", start)
    names = sorted(
        {n for _, n in re.findall(r'\{\s*LLM_ARCH_(\w+)\s*,\s*"([^"]+)"\s*\}', source[start:end])}
        # llama.cpp's placeholder for "could not be read", not a real architecture.
        - {"(unknown)"}
    )
    if len(names) < 50:
        raise SystemExit(f"suspiciously few architectures ({len(names)}): the source layout changed")
    OUT.write_text(json.dumps({"tag": pin["tag"], "archs": names}, indent=2) + "\n")
    print(f"{len(names)} architectures for {pin['repo']}@{pin['tag']} -> {OUT.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
