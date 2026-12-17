# build/licenses

License texts of the components that are **not** in a package manager and therefore cannot be read
from `Cargo.lock` / `pnpm-lock.yaml`. `build/gen-third-party-notices.mjs` copies them into
`THIRD_PARTY_NOTICES`, which is bundled in every installer. Texts are fetched once from the upstream
tag that matches the version we ship, committed, and never edited.

| File | Component | Upstream path (tag) | Why it is here |
| --- | --- | --- | --- |
| `pi-LICENSE` | pi (MIT) | `earendil-works/pi` `LICENSE` (`v1.10.0`, see `pi/version.json`) | The pi release archive has no license file. |
| `uv-LICENSE-MIT`, `uv-LICENSE-APACHE` | uv (MIT OR Apache-2.0) | `astral-sh/uv` `LICENSE-MIT`, `LICENSE-APACHE` (`0.13.17`, see `build/uv-version.json`) | The uv release archives have no license file. |
| `aion-agents-LICENSE`, `aion-agents-NOTICE` | AION_Agents (Apache-2.0) | `AION-by-ASA-Computer/AION_Agents` `LICENSE`, `NOTICE` (`v2.0.0`) | Components of its chat-ui were copied into `ui/src` (`docs/ui-port-manifest.md`). Apache-2.0 section 4 requires the license and the NOTICE to travel with them. |

When pi, uv or the AION_Agents commit changes, refetch the matching files (for example
`gh api -H "Accept: application/vnd.github.raw" "repos/astral-sh/uv/contents/LICENSE-MIT?ref=<tag>"`),
update the tag in the table, then run `node build/gen-third-party-notices.mjs`.
