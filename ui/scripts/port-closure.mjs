#!/usr/bin/env node
/**
 * Porting manifest generator for the from-scratch rebuild of the chat UI.
 *
 * Role: walks the transitive import graph of the chat-ui entry points we want to reproduce
 * (chat, left sidebar, window frame, right dock) inside the read-only submodule
 * `vendor/aion-agent/chat-ui`, assigns every reachable file a *disposition* (copy as is, copy and
 * prune, rewrite, drop) and writes `docs/ui-port-manifest.md`. The manifest is the checklist of
 * the port and, because it records the pinned upstream commit, the tool to diff against future
 * upstream updates (the copies no longer follow the vendor automatically).
 *
 * It also lists which exports of `lib/api/*` the kept files really use: that list is the real,
 * minimal API surface the new data layer (`ui/src/data/`) has to provide — nothing else.
 *
 * Read-only on the vendor; writes only the manifest. Run from the repo root or from `ui/`:
 *   node ui/scripts/port-closure.mjs            # rewrite docs/ui-port-manifest.md
 *   node ui/scripts/port-closure.mjs --stdout   # print instead of writing
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoDir = path.resolve(here, '..', '..')
const chatUi = path.join(repoDir, 'vendor', 'aion-agent', 'chat-ui')
const manifestPath = path.join(repoDir, 'docs', 'ui-port-manifest.md')

/** Entry points of the port: the screens the desktop has to reproduce. */
const ENTRIES = [
  'components/chat/ChatWorkspace.tsx',
  'components/layout/ThreadSidebar.tsx',
  'components/layout/AppShell.tsx',
  'components/layout/ChatHeader.tsx',
  'components/layout/SidebarProfileMenu.tsx',
  'components/layout/MainShell.tsx',
]

/**
 * Disposition rules, first match wins. A file listed as `drop` is neither copied nor followed:
 * its own imports only enter the graph if another kept file reaches them.
 *
 * Dispositions:
 *  - `identical`: copy verbatim (pure logic or a leaf component that needs no change)
 *  - `prune`:     copy, then remove dead branches / replace `next/*` and `@/lib/api/*` imports
 *  - `rewrite`:   too coupled to the web server; rebuilt on the new `@/data/*` ports
 *  - `drop`:      out of scope for the desktop (see the approved plan)
 */
const RULES = [
  // Out of scope: features pi does not support yet, server-only concerns, excluded channels.
  { re: /^components\/(research|memory|project-memory|query-memory|user-memory|integrations|auth)\//, d: 'drop', why: 'dock panel / page without pi support (memory, research) or server-only (auth, integrations)' },
  { re: /^components\/brand\/(WhatsApp|Telegram)Icon/, d: 'drop', why: 'WhatsApp/Telegram are excluded for good' },
  { re: /^components\/brand\/BrandingSync/, d: 'drop', why: 'tenant branding is fetched from a server' },
  { re: /^components\/dock\/PromptDebugPanel/, d: 'drop', why: 'prompt debug is not in v1' },
  // Dock (right panel), Phase 5 (docs/piano-fase-5-dock.md T0): `why` records the desktop target.
  { re: /^components\/dock\/ArtifactsPanel/, d: 'prune', why: 'artifact tab: pruned copy → ui/src/dock/ArtifactsPanel.tsx (token/project/agent/toolLedger props dropped: no callers in the kept copy, verified by grep)' },
  // Orphan verified by grep in the vendor tree: nothing imports ToolResultsPanel, and the kept
  // ArtifactsPanel never renders its `toolLedgerEntries` prop (docs/piano-fase-5-dock.md T0).
  { re: /^components\/dock\/ToolResultsPanel/, d: 'drop', why: 'orphan in the vendor: no importer (grep); the kept ArtifactsPanel never renders toolLedgerEntries' },
  // Plan/sub-agent tabs are out of v1: pi emits no plan events and has no sub-agents
  // (docs/ui-dock-feasibility.md). Side threads were ported later (docs/architettura.md, "Thread").
  { re: /^components\/dock\/PlanDockPanel/, d: 'drop', why: 'not ported: the desktop has its own `ui/src/dock/PlanDockPanel.tsx` (Plan Mode via the `aion-plan` pi extension; the vendor panel needs the server orchestrator)' },
  { re: /^components\/dock\/(TaskPlanManagerV4|SubagentPanel)/, d: 'drop', why: 'plan/sub-agent tabs out of v1: no server orchestrator, pi has no sub-agents' },
  { re: /^components\/dock\/SideThreadPanel/, d: 'prune', why: 'ported → ui/src/dock/SideThreadPanel.tsx (data from ports; compact composer; permission cards)' },
  { re: /^lib\/side-thread\/use-side-thread-chat/, d: 'rewrite', why: 'rewritten → ui/src/chat/side-thread/use-side-thread-chat.ts on `useConversation` + `useChatTurn` (no HTTP, no SSE)' },
  { re: /^(lib\/side-thread|components\/chat\/side-thread)\//, d: 'prune', why: 'ported → ui/src/chat/side-thread/ (imports only)' },
  { re: /^hooks\/use-plan-dock-state/, d: 'drop', why: 'replaced by the desktop `dock/usePlanState.ts` + `useDockState` (plan events come from the `aion-plan` pi extension)' },
  { re: /^components\/chat\/SubagentCard/, d: 'drop', why: 'sub-agent tab out of v1' },
  { re: /^lib\/subagent\/panel-context/, d: 'drop', why: 'sub-agent tab out of v1' },
  // Auth / Knowledge Hub / projects dependencies: the chat-files sections cover the desktop case
  // (dead props once the desktop ArtifactsPanel copy stops accepting them).
  { re: /^components\/(dock\/(AgentFilesSection|ProjectFilesSection)|projects\/(DocumentsSection|project-ui))/, d: 'drop', why: 'auth/projects dependency: chat-files sections cover the desktop use case (dead props in the kept copy)' },
  { re: /^components\/dock\/StreamingContentPreview/, d: 'prune', why: 'artifact tab preview pane: pruned copy → ui/src/dock/StreamingContentPreview.tsx (imports unchanged: local api-shim/reducer/types)' },
  { re: /^components\/chat\/KhubPdfViewer/, d: 'prune', why: 'file tab preview: ported → ui/src/dock/FilePreview.tsx (local pdfjs worker instead of unpkg CDN; AION api deps replaced by the files port)' },
  { re: /^components\/chat\/PiiReviewArtifactBlock/, d: 'drop', why: 'PII review is a server feature' },
  { re: /^lib\/api\/(research|project-memory|query-memory|user-memory|plan-execution|telegram|whatsapp|api-keys|feature-errors)/, d: 'drop', why: 'API of a dropped feature' },
  { re: /^hooks\/use-plan-execution-/, d: 'drop', why: 'plan execution needs the server orchestrator; the desktop tracks progress from the `plan_execution` chunk (`dock/usePlanState.ts`)' },
  { re: /^lib\/(auth|branding|integrations)\//, d: 'drop', why: 'no login/branding/integrations in the personal space' },
  // Pure state logic shared with the translator: copied untouched (contract with the renderers).
  { re: /^lib\/sse\//, d: 'identical', why: 'pure reducer/types: the contract with every renderer' },
  // Data access: replaced by typed ports in ui/src/data (no HTTP).
  { re: /^lib\/api\//, d: 'rewrite', why: 'HTTP client: replaced by the `@/data/*` ports' },
  // The two monsters are split, not copied whole.
  { re: /^components\/chat\/ChatWorkspace\.tsx$/, d: 'rewrite', why: 'split into ChatView + useConversation + useChatTurn + Composer + MessageList' },
  { re: /^components\/layout\/ThreadSidebar\.tsx$/, d: 'rewrite', why: 'split into Sidebar/* (sections, rows, folders, project tree)' },
  { re: /^components\/layout\/MainShell\.tsx$/, d: 'rewrite', why: 'merged with our DesktopMainShell into shell/' },
  // Locale bundles are pruned to the keys actually used.
  { re: /^lib\/i18n\/locales\//, d: 'prune', why: 'keep it/en and only the used keys' },
  // Default for everything else that is reachable.
  { re: /./, d: 'prune', why: 'copy, replace next/* and @/lib/api imports, drop dead branches' },
]

/** Extensions tried when resolving an import without extension. */
const EXTS = ['.ts', '.tsx', '.js', '.jsx', '.json', '']

/** Resolve an import specifier of a vendor file to an absolute file path, or null (package import). */
function resolveImport(fromFile, spec) {
  let base
  if (spec.startsWith('@/')) base = path.join(chatUi, spec.slice(2))
  else if (spec.startsWith('.')) base = path.resolve(path.dirname(fromFile), spec)
  else return null
  for (const ext of EXTS) {
    for (const candidate of [base + ext, path.join(base, 'index' + ext)]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    }
  }
  return null
}

/** Disposition of a vendor file given its path relative to chat-ui. */
function classify(rel) {
  return RULES.find((r) => r.re.test(rel))
}

/** Static + dynamic import / re-export statements of a source file. */
const IMPORT_RE = /(?:import|export)\s+(?:type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g

const seen = new Map() // abs path -> { rel, lines, rule, via }
const apiSymbols = new Map() // rel api module -> Set of imported names (from kept files only)
const queue = ENTRIES.map((e) => ({ abs: path.join(chatUi, e), via: '(entry)' }))

while (queue.length) {
  const { abs, via } = queue.pop()
  if (seen.has(abs)) continue
  const rel = path.relative(chatUi, abs)
  const rule = classify(rel)
  const src = fs.readFileSync(abs, 'utf8')
  seen.set(abs, { rel, lines: src.split('\n').length, rule, via })
  // Dropped files are listed but not followed: whatever only they import stays out of the graph.
  if (rule.d === 'drop') continue
  let m
  IMPORT_RE.lastIndex = 0
  while ((m = IMPORT_RE.exec(src))) {
    const spec = m[2] ?? m[3] ?? m[4]
    const target = resolveImport(abs, spec)
    if (!target) continue
    const targetRel = path.relative(chatUi, target)
    queue.push({ abs: target, via: rel })
    // Record which API functions kept files use: this is the surface the new ports must offer.
    if (/^lib\/api\//.test(targetRel) && m[1] && classify(targetRel).d !== 'drop') {
      const names = m[1]
        .replace(/[{}]/g, '')
        .split(',')
        .map((s) => s.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0])
        .filter(Boolean)
      if (!apiSymbols.has(targetRel)) apiSymbols.set(targetRel, new Set())
      for (const n of names) apiSymbols.get(targetRel).add(n)
    }
  }
}

/** Pinned upstream commit, so every disposition is relative to a known source. */
const commit = execFileSync('git', ['-C', path.join(repoDir, 'vendor', 'aion-agent'), 'rev-parse', '--short', 'HEAD'])
  .toString()
  .trim()

const rows = [...seen.values()].sort((a, b) => a.rel.localeCompare(b.rel))
const totals = {}
for (const r of rows) {
  const t = (totals[r.rule.d] ??= { files: 0, lines: 0 })
  t.files++
  t.lines += r.lines
}

const out = []
out.push('# Manifest di porting della chat-ui', '')
out.push('> Generato da `ui/scripts/port-closure.mjs`: non modificare a mano (rigenerare).')
out.push(`> Sorgente: \`vendor/aion-agent/chat-ui\` al commit \`${commit}\`. Piano: vedi la sezione "Frontend desktop" di \`architettura.md\`.`, '')
out.push('## Riepilogo', '', '| Disposizione | File | Righe |', '| --- | ---: | ---: |')
for (const d of ['identical', 'prune', 'rewrite', 'drop']) {
  const t = totals[d] ?? { files: 0, lines: 0 }
  out.push(`| ${d} | ${t.files} | ${t.lines} |`)
}
const kept = rows.filter((r) => r.rule.d !== 'drop')
out.push(`| **da portare (senza drop)** | **${kept.length}** | **${kept.reduce((s, r) => s + r.lines, 0)}** |`, '')
out.push('Le righe contano i file così come sono nel vendor: dopo la potatura il totale scende (stima 25–30k).', '')
out.push('## Superficie API realmente usata dai file portati', '')
out.push('Sono le sole funzioni che i porti `@/data/*` devono offrire. Ciò che non compare qui non va implementato.', '')
for (const [mod, names] of [...apiSymbols.entries()].sort()) {
  out.push(`- \`${mod}\` (${names.size}): ${[...names].sort().map((n) => `\`${n}\``).join(', ')}`)
}
out.push('', '## File', '', '| File | Righe | Disposizione | Motivo | Raggiunto da |', '| --- | ---: | --- | --- | --- |')
for (const r of rows) out.push(`| \`${r.rel}\` | ${r.lines} | ${r.rule.d} | ${r.rule.why} | \`${r.via}\` |`)
out.push('')

// Static appendix: the schedules screens are NOT in the import closure above (the closure starts
// from the chat shell), they were ported later by hand for the Automazioni feature
// (docs/piano-automazioni.md). Kept here, not in the generated file only, so regenerating the
// manifest does not erase their disposition. Line counts: vendor -> desktop copy.
out.push('## Porting delle automazioni (fuori dal grafo, a mano)', '')
out.push(
  'Schermate di `components/schedules/` e builder cron portati col piano `docs/piano-automazioni.md` (stesso commit sorgente). Righe: vendor → desktop.',
  '',
  '| File sorgente | Righe | Disposizione | Destinazione | Cambi desktop |',
  '| --- | ---: | --- | --- | --- |',
  '| `components/schedules/CronScheduleBuilder.tsx` | 309 → 302 | prune | `ui/src/screens/schedules/CronScheduleBuilder.tsx` | import `@/lib/api` e `next/*` sostituiti |',
  '| `components/schedules/DeleteScheduleDialog.tsx` | 129 → 108 | prune | `ui/src/screens/schedules/DeleteScheduleDialog.tsx` | usa la porta `schedules` |',
  '| `components/schedules/ScheduleJobCard.tsx` | 262 → 263 | prune | `ui/src/screens/schedules/ScheduleJobCard.tsx` | chip modalità permessi e progetto; motivi di pausa `profile_missing`, `project_access_lost` |',
  '| `components/schedules/ScheduleJobDialog.tsx` | 562 → 542 | prune | `ui/src/screens/schedules/ScheduleJobDialog.tsx` | campo modalità permessi (ask/auto/full); progetto fisso nel tab progetto |',
  '| `components/schedules/ScheduleStatsBar.tsx` | 58 → 63 | prune | `ui/src/screens/schedules/ScheduleStatsBar.tsx` | tipi dalla porta |',
  '| `components/schedules/SchedulesEmptyState.tsx` | 86 → 91 | prune | `ui/src/screens/schedules/SchedulesEmptyState.tsx` | testi it/en desktop |',
  '| `components/schedules/SchedulesPanel.tsx` | 424 → 309 | prune | `ui/src/screens/schedules/SchedulesPanel.tsx` | tolti polling HTTP e dipendenze Next; dati da `useAutomations`; avviso ciclo di vita e switch avvio automatico |',
  '| `lib/cron/schedule-builder.ts` | 188 → 193 | prune | `ui/src/lib/cron/schedule-builder.ts` | corretta la lettura delle liste (`1,15`) |',
  '| `components/projects/AutomationsSection.tsx` | 216 → 111 | prune | `ui/src/screens/projects/AutomationsSection.tsx` | tab Automazioni del progetto, filtrato per `project_id` |',
  '',
  'Nuovi, senza controparte nel vendor: `ui/src/data/schedules.ts` (porta), `ui/src/data/adapters/{shell,store}/schedules.ts` (adapter shell e memory), `screens/schedules/schedules-logic.ts`, `screens/schedules/useAutomations.ts`.',
  '',
)

if (process.argv.includes('--stdout')) process.stdout.write(out.join('\n'))
else {
  fs.writeFileSync(manifestPath, out.join('\n'))
  console.log(`wrote ${path.relative(repoDir, manifestPath)}: ${rows.length} files (${kept.length} to port)`)
}
