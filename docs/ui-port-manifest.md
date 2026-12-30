# Manifest di porting della chat-ui

> Generato da `ui/scripts/port-closure.mjs`: non modificare a mano (rigenerare).
> Sorgente: `vendor/aion-agent/chat-ui` al commit `9edec8a`. Piano: vedi la sezione "Frontend desktop" di `architettura.md`.

## Riepilogo

| Disposizione | File | Righe |
| --- | ---: | ---: |
| identical | 12 | 2664 |
| prune | 94 | 22550 |
| rewrite | 7 | 11349 |
| drop | 22 | 5184 |
| **da portare (senza drop)** | **113** | **36563** |

Le righe contano i file così come sono nel vendor: dopo la potatura il totale scende (stima 25–30k).

## Superficie API realmente usata dai file portati

Sono le sole funzioni che i porti `@/data/*` devono offrire. Ciò che non compare qui non va implementato.

- `lib/api/aion.ts` (59): `ChatExportEmptyError`, `ChatFolder`, `ChatFolderError`, `ChatHistoryArtifact`, `ChatHistoryMessage`, `ChatHistoryStep`, `ChatPrepareMcpError`, `ConversationHistoryResult`, `ConversationSummary`, `DEFAULT_LLM_PROVIDER`, `MessageBranchInfo`, `ProfileRow`, `SessionFileRow`, `SideThreadAnchor`, `SideThreadSummary`, `ToolLedgerEntry`, `VoiceTranscribeError`, `answerElicitation`, `baseUserHeaders`, `chatStop`, `consumeChatStream`, `createChatFolder`, `createSideThread`, `deleteChatFolder`, `deleteConversation`, `drainSessionEventsLoop`, `exportConversationPdf`, `fetchActiveStreamConversations`, `fetchConversationDetails`, `fetchConversationHistory`, `fetchKhubFileContent`, `fetchProfiles`, `fetchPromptSnapshots`, `fetchStreamStatus`, `fetchToolLedger`, `fetchVoiceStatus`, `forkConversation`, `getChatStreamReconnect`, `jsonHeaders`, `listChatFolders`, `listChatUiConversations`, `listSessionFilesSubdir`, `listSessionUploads`, `listSideThreads`, `moveConversationToFolder`, `openSessionEventsStream`, `patchMessageTimeline`, `postChatStream`, `rateMessage`, `saveAssistantMessage`, `saveChatMessage`, `sessionDownloadUrl`, `transcribeVoice`, `updateChatFolder`, `updateConversationMetadata`, `updateConversationProfile`, `updateConversationTitle`, `uploadSessionFileWithProgress`, `waitForChatPrepare`
- `lib/api/projects.ts` (11): `PROJECTS_CHANGED_EVENT`, `Project`, `ProjectsError`, `createProjectConversation`, `createProjectFolder`, `deleteProjectFolder`, `listProjectConversations`, `listProjectFolders`, `listProjects`, `moveProjectConversation`, `renameProjectFolder`
- `lib/api/user-preferences.ts` (6): `fetchCurrentUser`, `readDefaultProfileSlug`, `readStoredDefaultProfileSlug`, `resolveDefaultProfileSlug`, `syncDefaultProfileSlug`, `writeStoredDefaultProfileSlug`

## File

| File | Righe | Disposizione | Motivo | Raggiunto da |
| --- | ---: | --- | --- | --- |
| `components/brand/ChatBrand.tsx` | 80 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `components/brand/PoweredByAion.tsx` | 29 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/brand/ChatBrand.tsx` |
| `components/brand/TelegramIcon.tsx` | 32 | drop | WhatsApp/Telegram are excluded for good | `components/layout/ThreadSidebar.tsx` |
| `components/brand/WhatsAppIcon.tsx` | 32 | drop | WhatsApp/Telegram are excluded for good | `components/layout/ThreadSidebar.tsx` |
| `components/chat/AgentModeSelectChip.tsx` | 142 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/AgentStepLabel.tsx` | 64 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/BranchNavigator.tsx` | 71 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/ChatDragDrop.tsx` | 100 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/ChatEmptyState.tsx` | 65 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/ChatWorkspace.tsx` | 6663 | rewrite | split into ChatView + useConversation + useChatTurn + Composer + MessageList | `components/layout/ChatHeader.tsx` |
| `components/chat/CircularUploadProgress.tsx` | 85 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/CodeArtifactBlock.tsx` | 241 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/CodeGenerationLoader.tsx` | 63 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/CompactTurnActivity.tsx` | 964 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/ComposerOptionRow.tsx` | 137 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/ContextBudgetBar.tsx` | 393 | drop | replaced by the desktop `ui/src/chat/components/ContextMeter.tsx` (data from the `aion-context` pi extension) | `components/chat/ChatWorkspace.tsx` |
| `components/chat/ElicitationCard.tsx` | 226 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/ExportChatDialog.tsx` | 163 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `components/chat/GeneratedFileCard.tsx` | 237 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/KhubPdfViewer.tsx` | 249 | prune | file tab preview: ported → ui/src/dock/FilePreview.tsx (local pdfjs worker instead of unpkg CDN; AION api deps replaced by the files port) | `components/chat/ChatWorkspace.tsx` |
| `components/chat/MarkdownCodeBlock.tsx` | 144 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/markdown/markdownCodeComponents.tsx` |
| `components/chat/MermaidBlock.tsx` | 323 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/markdown/markdownCodeComponents.tsx` |
| `components/chat/MessageActions.tsx` | 207 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/PiiReviewArtifactBlock.tsx` | 133 | drop | PII review is a server feature | `components/chat/TurnTimeline.tsx` |
| `components/chat/ReasoningDisclosure.tsx` | 55 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/SessionCharts.tsx` | 360 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/ShimmerText.tsx` | 32 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/StatusProgressCard.tsx` |
| `components/chat/side-thread/SelectionThreadPopover.tsx` | 78 | prune | ported → ui/src/chat/side-thread/ (imports only) | `components/chat/ChatWorkspace.tsx` |
| `components/chat/StatusProgressCard.tsx` | 39 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/SubagentCard.tsx` | 431 | drop | sub-agent tab out of v1 | `components/chat/TurnTimeline.tsx` |
| `components/chat/TurnTimeline.tsx` | 481 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/VoiceInputButton.tsx` | 98 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/WebResearchViews.tsx` | 475 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/dock/AgentFilesSection.tsx` | 177 | drop | auth/projects dependency: chat-files sections cover the desktop use case (dead props in the kept copy) | `components/chat/ChatWorkspace.tsx` |
| `components/dock/ArtifactsPanel.tsx` | 591 | prune | artifact tab: pruned copy → ui/src/dock/ArtifactsPanel.tsx (token/project/agent/toolLedger props dropped: no callers in the kept copy, verified by grep) | `components/chat/ChatWorkspace.tsx` |
| `components/dock/PlanDockPanel.tsx` | 99 | drop | not ported: the desktop has its own `ui/src/dock/PlanDockPanel.tsx` (Plan Mode via the `aion-plan` pi extension; the vendor panel needs the server orchestrator) | `components/plan/PlanPanel.tsx` |
| `components/dock/ProjectFilesSection.tsx` | 408 | drop | auth/projects dependency: chat-files sections cover the desktop use case (dead props in the kept copy) | `components/chat/ChatWorkspace.tsx` |
| `components/dock/PromptDebugPanel.tsx` | 371 | drop | prompt debug is not in v1 | `components/chat/ChatWorkspace.tsx` |
| `components/dock/SideThreadPanel.tsx` | 338 | prune | ported → ui/src/dock/SideThreadPanel.tsx (data from ports; compact composer; permission cards) | `components/chat/ChatWorkspace.tsx` |
| `components/dock/StreamingContentPreview.tsx` | 56 | prune | artifact tab preview pane: pruned copy → ui/src/dock/StreamingContentPreview.tsx (imports unchanged: local api-shim/reducer/types) | `components/dock/ArtifactsPanel.tsx` |
| `components/dock/SubagentPanel.tsx` | 287 | drop | plan/sub-agent tabs out of v1: no server orchestrator, pi has no sub-agents | `components/chat/ChatWorkspace.tsx` |
| `components/layout/AppShell.tsx` | 209 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/MainShell.tsx` |
| `components/layout/CapabilitiesChip.tsx` | 95 | drop | only its types were used, by the replaced `ContextBudgetBar` | `components/chat/ContextBudgetBar.tsx` |
| `components/layout/ChatHeader.tsx` | 206 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `(entry)` |
| `components/layout/ExtensionNavLinks.tsx` | 87 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `components/layout/MainShell.tsx` | 115 | rewrite | merged with our DesktopMainShell into shell/ | `(entry)` |
| `components/layout/SidebarProfileMenu.tsx` | 323 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `components/layout/ThreadSidebar.tsx` | 2130 | rewrite | split into Sidebar/* (sections, rows, folders, project tree) | `components/layout/MainShell.tsx` |
| `components/layout/VersionTag.tsx` | 21 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/MainShell.tsx` |
| `components/memory/MemoryDockPanel.tsx` | 412 | drop | dock panel / page without pi support (memory, research) or server-only (auth, integrations) | `components/chat/ChatWorkspace.tsx` |
| `components/my-profiles/ModalShell.tsx` | 113 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ExportChatDialog.tsx` |
| `components/plan/PlanExecutionChatBanner.tsx` | 159 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/plan/PlanPanel.tsx` | 291 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/plan/TaskActivityFeed.tsx` | 227 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/plan/TaskChatView.tsx` |
| `components/plan/TaskChatView.tsx` | 247 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/research/DeepResearchPanel.tsx` | 977 | drop | dock panel / page without pi support (memory, research) or server-only (auth, integrations) | `components/chat/ChatWorkspace.tsx` |
| `components/ui/ErrorBoundary.tsx` | 47 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/ui/logo.tsx` | 125 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/brand/ChatBrand.tsx` |
| `components/ui/Switch.tsx` | 64 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ExportChatDialog.tsx` |
| `hooks/use-pending-session-uploads.ts` | 192 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/chat/pending-first-message.ts` |
| `hooks/use-plan-dock-state.ts` | 215 | drop | replaced by the desktop `dock/usePlanState.ts` + `useDockState` (plan events come from the `aion-plan` pi extension) | `components/chat/ChatWorkspace.tsx` |
| `hooks/use-plan-execution-progress.ts` | 245 | drop | plan execution needs the server orchestrator; the desktop tracks progress from the `plan_execution` chunk (`dock/usePlanState.ts`) | `components/chat/ChatWorkspace.tsx` |
| `hooks/use-plan-execution-rehydrate.ts` | 159 | drop | plan execution needs the server orchestrator; the desktop tracks progress from the `plan_execution` chunk (`dock/usePlanState.ts`) | `components/chat/ChatWorkspace.tsx` |
| `hooks/use-voice-dictation.ts` | 195 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/VoiceInputButton.tsx` |
| `lib/api/aion.ts` | 1547 | rewrite | HTTP client: replaced by the `@/data/*` ports | `lib/runtime/runtime-settings-store.ts` |
| `lib/api/plan-execution.ts` | 293 | drop | API of a dropped feature | `lib/plan-execution-view.ts` |
| `lib/api/project-memory.ts` | 190 | drop | API of a dropped feature | `components/chat/ChatWorkspace.tsx` |
| `lib/api/projects.ts` | 528 | rewrite | HTTP client: replaced by the `@/data/*` ports | `lib/shell/use-sidebar-projects.ts` |
| `lib/api/research.ts` | 292 | drop | API of a dropped feature | `components/chat/ChatWorkspace.tsx` |
| `lib/api/user-preferences.ts` | 73 | rewrite | HTTP client: replaced by the `@/data/*` ports | `components/chat/ChatWorkspace.tsx` |
| `lib/artifacts.ts` | 24 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/sse/splitCompactTurn.ts` |
| `lib/attachments.ts` | 29 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/api/aion.ts` |
| `lib/auth/current-user.tsx` | 198 | drop | no login/branding/integrations in the personal space | `components/layout/ThreadSidebar.tsx` |
| `lib/auth/storage.ts` | 35 | drop | no login/branding/integrations in the personal space | `components/layout/SidebarProfileMenu.tsx` |
| `lib/auth/use-stored-auth.ts` | 24 | drop | no login/branding/integrations in the personal space | `components/layout/MainShell.tsx` |
| `lib/branding/branding.ts` | 141 | drop | no login/branding/integrations in the personal space | `components/brand/ChatBrand.tsx` |
| `lib/chat-debug.ts` | 27 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/use-conversation-transcript.ts` |
| `lib/chat/pending-first-message.ts` | 51 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/chat/profile-llm-defaults.ts` | 66 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/cn.ts` | 7 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/SidebarProfileMenu.tsx` |
| `lib/config.ts` | 26 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/api/aion.ts` |
| `lib/dev-flags.ts` | 10 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/chat-debug.ts` |
| `lib/extract-message-text.ts` | 22 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/format-turn-time.ts` | 46 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/hooks/use-auto-resize-textarea.ts` | 92 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/hooks/use-breakpoint.ts` | 23 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/MainShell.tsx` |
| `lib/i18n/i18n-store.ts` | 166 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/i18n/use-t.ts` |
| `lib/i18n/locale-options.ts` | 18 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/SidebarProfileMenu.tsx` |
| `lib/i18n/locales/de.json` | 1870 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/en.json` | 1870 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/es.json` | 1870 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/fr.json` | 1870 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/it.json` | 1870 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/sync-language.ts` | 24 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/SidebarProfileMenu.tsx` |
| `lib/i18n/use-t.ts` | 32 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `lib/layout/dock-tab.ts` | 17 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ChatHeader.tsx` |
| `lib/layout/dock-width-store.ts` | 58 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/AppShell.tsx` |
| `lib/markdown/markdownCodeComponents.tsx` | 47 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/memory/profile-capabilities.ts` | 104 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/merge-chat-history.ts` | 117 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/message-feedback.ts` | 53 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/plan-execution-view.ts` | 181 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/profile/user-appearance.ts` | 39 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/SidebarProfileMenu.tsx` |
| `lib/research-debug.ts` | 22 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/runtime/runtime-settings-store.ts` | 354 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/MainShell.tsx` |
| `lib/session-file-paths.ts` | 128 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `lib/shell/shell-context.tsx` | 235 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/MainShell.tsx` |
| `lib/shell/use-chat-folders.ts` | 229 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `lib/shell/use-collapsed-sections.ts` | 69 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `lib/shell/use-conversation-threads.ts` | 127 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/shell/shell-context.tsx` |
| `lib/shell/use-sidebar-projects.ts` | 538 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `lib/side-thread/anchor.ts` | 165 | prune | ported → ui/src/chat/side-thread/ (imports only) | `lib/side-thread/use-text-selection-anchor.ts` |
| `lib/side-thread/use-side-thread-chat.ts` | 293 | rewrite | rewritten → ui/src/chat/side-thread/use-side-thread-chat.ts on `useConversation` + `useChatTurn` (no HTTP, no SSE) | `components/chat/ChatWorkspace.tsx` |
| `lib/side-thread/use-side-thread-highlights.ts` | 275 | prune | ported → ui/src/chat/side-thread/ (imports only) | `components/chat/ChatWorkspace.tsx` |
| `lib/side-thread/use-text-selection-anchor.ts` | 134 | prune | ported → ui/src/chat/side-thread/ (imports only) | `components/chat/ChatWorkspace.tsx` |
| `lib/sidebar/branch-tree.ts` | 64 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `lib/sse/citations.ts` | 47 | identical | pure reducer/types: the contract with every renderer | `components/chat/ChatWorkspace.tsx` |
| `lib/sse/coalesceTurnSegments.ts` | 71 | identical | pure reducer/types: the contract with every renderer | `components/chat/TurnTimeline.tsx` |
| `lib/sse/filePreviewTools.ts` | 34 | identical | pure reducer/types: the contract with every renderer | `components/chat/TurnTimeline.tsx` |
| `lib/sse/formatToolInput.ts` | 46 | identical | pure reducer/types: the contract with every renderer | `components/chat/CompactTurnActivity.tsx` |
| `lib/sse/parseChatStream.ts` | 84 | identical | pure reducer/types: the contract with every renderer | `lib/api/aion.ts` |
| `lib/sse/planDisplay.ts` | 371 | identical | pure reducer/types: the contract with every renderer | `lib/sse/types.ts` |
| `lib/sse/reducer.ts` | 1008 | identical | pure reducer/types: the contract with every renderer | `lib/side-thread/use-side-thread-chat.ts` |
| `lib/sse/splitCompactTurn.ts` | 217 | identical | pure reducer/types: the contract with every renderer | `components/chat/TurnTimeline.tsx` |
| `lib/sse/toolOutputParse.ts` | 21 | identical | pure reducer/types: the contract with every renderer | `lib/sse/reducer.ts` |
| `lib/sse/turnOutcomeMessage.ts` | 50 | identical | pure reducer/types: the contract with every renderer | `components/chat/TurnTimeline.tsx` |
| `lib/sse/types.ts` | 371 | identical | pure reducer/types: the contract with every renderer | `lib/api/aion.ts` |
| `lib/sse/webToolParse.ts` | 344 | identical | pure reducer/types: the contract with every renderer | `components/chat/CompactTurnActivity.tsx` |
| `lib/stream-activity.ts` | 156 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `lib/stream-recovery.ts` | 60 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/subagent/panel-context.ts` | 33 | drop | sub-agent tab out of v1 | `components/chat/ChatWorkspace.tsx` |
| `lib/theme/chat-theme.ts` | 46 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/SidebarProfileMenu.tsx` |
| `lib/use-conversation-transcript.ts` | 97 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/uuid.ts` | 24 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/shell/use-conversation-threads.ts` |
| `lib/version.ts` | 11 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/VersionTag.tsx` |

## Porting delle automazioni (fuori dal grafo, a mano)

Schermate di `components/schedules/` e builder cron portati col piano `docs/piano-automazioni.md` (stesso commit sorgente). Righe: vendor → desktop.

| File sorgente | Righe | Disposizione | Destinazione | Cambi desktop |
| --- | ---: | --- | --- | --- |
| `components/schedules/CronScheduleBuilder.tsx` | 309 → 302 | prune | `ui/src/screens/schedules/CronScheduleBuilder.tsx` | import `@/lib/api` e `next/*` sostituiti |
| `components/schedules/DeleteScheduleDialog.tsx` | 129 → 108 | prune | `ui/src/screens/schedules/DeleteScheduleDialog.tsx` | usa la porta `schedules` |
| `components/schedules/ScheduleJobCard.tsx` | 262 → 263 | prune | `ui/src/screens/schedules/AutomationPoster.tsx` | ridisegnato come riquadro nello stile di Agenti; chip modalità permessi e progetto; motivi di pausa `profile_missing`, `project_access_lost` |
| `components/schedules/ScheduleJobDialog.tsx` | 562 → 542 | prune | `ui/src/screens/schedules/ScheduleJobDialog.tsx` | ridisegnato in tre passi accanto al riquadro; campo modalità permessi (ask/auto/full); progetto fisso nel tab progetto |
| `components/schedules/ScheduleStatsBar.tsx` | 58 → 0 | drop | — | sostituito dai conteggi nel filtro di `SchedulesPanel` |
| `components/schedules/SchedulesEmptyState.tsx` | 86 → 91 | prune | `ui/src/screens/schedules/SchedulesEmptyState.tsx` | testi it/en desktop |
| `components/schedules/SchedulesPanel.tsx` | 424 → 309 | prune | `ui/src/screens/schedules/SchedulesPanel.tsx` | tolti polling HTTP e dipendenze Next; dati da `useAutomations`; avviso ciclo di vita e switch avvio automatico |
| `lib/cron/schedule-builder.ts` | 188 → 193 | prune | `ui/src/lib/cron/schedule-builder.ts` | corretta la lettura delle liste (`1,15`) |
| `components/projects/AutomationsSection.tsx` | 216 → 111 | prune | `ui/src/screens/projects/AutomationsSection.tsx` | tab Automazioni del progetto, filtrato per `project_id`; riquadri di `AutomationGrid` |

Nuovi, senza controparte nel vendor: `ui/src/data/schedules.ts` (porta), `ui/src/data/adapters/{shell,store}/schedules.ts` (adapter shell e memory), `screens/schedules/schedules-logic.ts`, `screens/schedules/useAutomations.ts`, `screens/schedules/{AutomationGrid,ClockFace,ScheduleArt,RunHistoryDialog}.tsx`, `screens/projects/{ProjectSheets,DeleteProjectDialog}.tsx`, `components/poster/` (stile e parti comuni dei riquadri).
