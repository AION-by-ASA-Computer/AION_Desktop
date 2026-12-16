#!/usr/bin/env python3
"""Generate src-tauri/src/models/catalog.json from seed.json + Hugging Face metadata.

Role: the local-model catalog must contain verifiable facts (file size, SHA-256, pinned git
revision, KV-cache geometry), never hand-typed numbers. This script reads only PUBLIC Hugging
Face metadata (model info, file tree with LFS hashes, config.json) and merges it with the
editorial fields of seed.json. Run it again to refresh sizes/revisions, then review the diff.

Usage:  python3 -I build/catalog/gen_catalog.py
Only the standard library is used; no secrets and no HF token are involved.
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE.parent.parent / "src-tauri" / "src" / "models" / "catalog.json"
HF = "https://huggingface.co"

# Bits per weight, only for display ("4-bit"); the real size always comes from the file itself.
BITS = {"Q3_K_M": 3, "Q4_K_M": 4, "Q5_K_M": 5, "Q6_K": 6, "Q8_0": 8}


def get_json(url: str):
    """GET a public JSON document."""
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "aion-catalog-gen"}), timeout=60) as r:
        return json.load(r)


def text_config(cfg: dict) -> dict:
    """Return the text-model section of a config.json (multimodal ones nest it in text_config)."""
    return cfg.get("text_config", cfg)


def kv_geometry(cfg: dict) -> dict:
    """KV-cache geometry needed to size the context: layers, KV heads, head dimension, max context."""
    t = text_config(cfg)
    heads = t["num_attention_heads"]
    head_dim = t.get("head_dim") or t["hidden_size"] // heads
    return {
        "layers": t["num_hidden_layers"],
        "kv_heads": t.get("num_key_value_heads", heads),
        "head_dim": head_dim,
        "max_context": t["max_position_embeddings"],
    }


def license_info(info: dict) -> dict:
    """License id from the repo card and whether the user must explicitly accept it.

    Apache-2.0 / MIT need no acceptance dialog; Gemma and Llama licenses carry use restrictions
    (architecture doc, "Licenze e riservatezza": show and accept before the download).
    """
    lic = (info.get("cardData") or {}).get("license", "unknown")
    return {"id": lic, "requires_acceptance": lic not in ("apache-2.0", "mit")}


def main() -> int:
    seed = json.loads((HERE / "seed.json").read_text())
    wanted = seed["quants_wanted"]
    models = []
    for m in seed["models"]:
        info = get_json(f"{HF}/api/models/{m['gguf_repo']}")
        rev = info["sha"]  # pin the exact commit: files can change under a branch name
        tree = get_json(f"{HF}/api/models/{m['gguf_repo']}/tree/{rev}")
        files = {f["path"]: f for f in tree if f["type"] == "file"}
        quants = []
        for q in wanted:
            name = f"{m['gguf_prefix']}-{q}.gguf"
            f = files.get(name)
            if not f or "lfs" not in f:
                print(f"  skip {m['id']} {q}: single-file GGUF not found", file=sys.stderr)
                continue
            quants.append({
                "id": q, "bits": BITS[q], "file": name,
                "size_bytes": f["lfs"]["size"], "sha256": f["lfs"]["oid"],
            })
        cfg = kv_geometry(get_json(f"{HF}/{m['config_repo']}/raw/main/config.json"))
        models.append({
            "id": m["id"], "name": m["name"], "developer": m["developer"],
            "license": license_info(info),
            "total_params_b": m["total_params_b"], "active_params_b": m["active_params_b"],
            "capabilities": m["capabilities"], "tool_tested": m["tool_tested"],
            "editorial_rank": m["editorial_rank"],
            "source": {"repo": m["gguf_repo"], "revision": rev},
            "arch": cfg, "quants": quants,
        })
        print(f"{m['id']}: {len(quants)} quants @ {rev[:8]}")
    OUT.write_text(json.dumps({"schema": 1, "models": models}, indent=2) + "\n")
    print("wrote", OUT)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
