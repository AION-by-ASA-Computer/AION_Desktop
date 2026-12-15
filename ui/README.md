# AION Desktop UI

React 19 + Vite + Tailwind v4 front end of AION Desktop (Tauri WebView). It is being rebuilt from
scratch: the chat-ui components we need are *copied* from the read-only submodule
`vendor/aion-agent` (nothing is compiled from the vendor any more) and talk to pi through typed
ports instead of a fake HTTP backend. The plan lives in
`~/.claude/plans/ciao-dopo-attente-analisi-soft-toast.md`; the per-file checklist is
[`docs/ui-port-manifest.md`](../docs/ui-port-manifest.md).

## Layout

| Path | Content |
| --- | --- |
| `src/styles/` | Tailwind entry (`globals.css`), design tokens, desktop base styles |
| `src/i18n/` | Language store, `useT`, `it`/`en` dictionaries (with the `desktop.*` namespace) |
| `src/lib/` | Small shared utilities and hooks (`cn`, `uuid`, theme, ...) |
| `src/router/` | History-API router: `Link`, `useRouter`, `usePathname`, `useSearchParams` |
| `src/screens/` | Screens; `Foundations.tsx` is a temporary check page of Phase 1 |
| `legacy/` | Pre-rebuild code (vendor-compiled UI + fake HTTP backend), **reference only**: not built, not linted, deleted at the end of the rebuild. Reusable pieces (`backend/pi`, screens) are moved out of it phase by phase |
| `scripts/port-closure.mjs` | Regenerates the port manifest from the vendor import graph |

## Commands

```bash
pnpm --filter ui dev     # Vite dev server (port 5173)
pnpm --filter ui build   # type-check + production build
pnpm --filter ui lint
pnpm --filter ui test
```

Every file copied from AION_Agents (Apache-2.0) starts with an attribution header naming the
source path and the commit (`c860fcd`).
