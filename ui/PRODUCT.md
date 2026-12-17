# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
Two audiences of equal weight, confirmed by the owner:
- Everyday users on ordinary Windows PCs (8–16 GB RAM, macOS and Linux later) who create personal agents and chat with them, with no company, server or IT help.
- Power users who configure agents in depth: skills, plugins, MCP servers, local models, fine-tuning.
Secondary (from docs/architettura.md): people with a company AION instance who optionally log in and see their company's chats and agents in the same UI.

## Product Purpose
AION Desktop is a private, installable desktop app (Tauri 2 shell, React + Vite UI in a WebView) that runs an AION assistant locally. The backend is `pi` (`pi --mode rpc`); there is no AION server. Each user builds their own agents (instructions, skills, MCP servers, model). Models are external APIs with the user's own key, or local models the app downloads and runs. The first release also brings AION's server features local: long-term memory (Mnemos), skill learning (Hermes), projects, automations, optional telemetry, and fine-tuning of local models on suitable GPUs.

## Positioning
[Open decision: the owner chose "something else" and has not yet described the differentiator versus other local AI chat apps. Facts from the repo that are true today: works with no server, account or company; optional login to a company AION instance; agents are pi skills/plugins/MCP; local-model fine-tuning is in scope. Confirm the final claim before using it in copy.]

## Operating Context
- Runs as a desktop window plus tray icon; light footprint is a goal (indicative: under 250 MB with the window open and a remote model, under 30 MB in tray).
- Navigation areas present in the code: chat, Agents, Models, Plugins (with a skill editor and import dialogs), Provider keys, Settings, and a dock.
- Heavy components (local models, fine-tuning) download only on request.

## Capabilities and Constraints
- Admin UI, WhatsApp and Telegram are permanently excluded; admin stays in the company instance's web panel.
- Secrets (provider keys, AION tokens) live only in the OS keychain, never shown in files or the WebView.
- The public AION_Agents repo and the `pi` binary are never modified; the UI is rebuilt from scratch in `ui/` (see docs/motivazioni-rifacimento-ui.md).
- Closed-source product: dependencies must be license-compatible.
- Login to a company instance runs in the system browser (PKCE, loopback return); optional from the first version.
- Terminology: "agent" (a.k.a. profile), "skill", "plugin", "provider key", "local model".

## Brand Commitments
- Product name: AION Desktop (family: AION, AION Agents, AION by ASA Computer).
- UI languages: Italian and English (`ui/src/i18n/locales/it.json`, `en.json`).
- Voice: plain, direct, no jargon where an everyday word works (confirmed).

## Evidence on Hand
- docs/architettura.md, PLAN.md, docs/motivazioni-rifacimento-ui.md, docs/ui-port-manifest.md.
- Existing implemented UI in `ui/src` (chat, screens, dock, shell). No testimonials, metrics or user research on hand; do not fabricate any.

## Product Principles
1. Works alone: nothing in the core flow may require a server, account or company.
2. Two depths, one app: everyday tasks stay simple, while power features (MCP, models, fine-tuning) are reachable without crowding the basics.
3. Local and private by default: the user's data and keys stay on their machine; anything that leaves is explicit.
4. Light and fast: the app must stay responsive on modest PCs; heavy features are opt-in.
5. The user owns their agents: they are easy to create, inspect, edit and import.

## Accessibility & Inclusion
Target WCAG 2.1 AA, full keyboard operability, and equal quality in Italian and English (confirmed).
