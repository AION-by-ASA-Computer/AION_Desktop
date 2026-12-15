# Manifest di porting della chat-ui

> Generato da `ui/scripts/port-closure.mjs`: non modificare a mano (rigenerare).
> Sorgente: `vendor/aion-agent/chat-ui` al commit `c860fcd`. Piano: vedi la sezione "Frontend desktop" di `architettura.md`.

## Riepilogo

| Disposizione | File | Righe |
| --- | ---: | ---: |
| identical | 12 | 2664 |
| prune | 105 | 26867 |
| rewrite | 7 | 11105 |
| drop | 15 | 3534 |
| **da portare (senza drop)** | **124** | **40636** |

Le righe contano i file così come sono nel vendor: dopo la potatura il totale scende (stima 25–30k).

## Superficie API realmente usata dai file portati

Sono le sole funzioni che i porti `@/data/*` devono offrire. Ciò che non compare qui non va implementato.

- `lib/api/agent-documents.ts` (3): `AgentDocument`, `downloadAgentDocument`, `listAgentDocuments`
- `lib/api/aion.ts` (59): `ChatExportEmptyError`, `ChatFolder`, `ChatFolderError`, `ChatHistoryArtifact`, `ChatHistoryMessage`, `ChatHistoryStep`, `ChatPrepareMcpError`, `ConversationHistoryResult`, `ConversationSummary`, `DEFAULT_LLM_PROVIDER`, `MessageBranchInfo`, `ProfileRow`, `SessionFileRow`, `SideThreadAnchor`, `SideThreadSummary`, `ToolLedgerEntry`, `VoiceTranscribeError`, `answerElicitation`, `baseUserHeaders`, `chatStop`, `consumeChatStream`, `createChatFolder`, `createSideThread`, `deleteChatFolder`, `deleteConversation`, `drainSessionEventsLoop`, `exportConversationPdf`, `fetchActiveStreamConversations`, `fetchConversationDetails`, `fetchConversationHistory`, `fetchKhubFileContent`, `fetchProfiles`, `fetchPromptSnapshots`, `fetchStreamStatus`, `fetchToolLedger`, `fetchVoiceStatus`, `forkConversation`, `getChatStreamReconnect`, `jsonHeaders`, `listChatFolders`, `listChatUiConversations`, `listSessionFilesSubdir`, `listSessionUploads`, `listSideThreads`, `moveConversationToFolder`, `openSessionEventsStream`, `patchMessageTimeline`, `postChatStream`, `rateMessage`, `saveAssistantMessage`, `saveChatMessage`, `sessionDownloadUrl`, `transcribeVoice`, `updateChatFolder`, `updateConversationMetadata`, `updateConversationProfile`, `updateConversationTitle`, `uploadSessionFileWithProgress`, `waitForChatPrepare`
- `lib/api/projects.ts` (20): `PROJECTS_CHANGED_EVENT`, `Project`, `ProjectDocument`, `ProjectDocumentsList`, `ProjectsError`, `check`, `createProjectConversation`, `createProjectFolder`, `deleteProjectDocument`, `deleteProjectFolder`, `downloadProjectDocument`, `getProject`, `listProjectConversations`, `listProjectDocuments`, `listProjectFolders`, `listProjects`, `moveProjectConversation`, `renameProjectFolder`, `retryProjectDocument`, `uploadProjectDocument`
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
| `components/chat/ContextBudgetBar.tsx` | 393 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/ElicitationCard.tsx` | 226 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/ExportChatDialog.tsx` | 163 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/ThreadSidebar.tsx` |
| `components/chat/GeneratedFileCard.tsx` | 237 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/KhubPdfViewer.tsx` | 249 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/MarkdownCodeBlock.tsx` | 144 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/markdown/markdownCodeComponents.tsx` |
| `components/chat/MermaidBlock.tsx` | 323 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/markdown/markdownCodeComponents.tsx` |
| `components/chat/MessageActions.tsx` | 207 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/PiiReviewArtifactBlock.tsx` | 133 | drop | PII review is a server feature | `components/chat/TurnTimeline.tsx` |
| `components/chat/ReasoningDisclosure.tsx` | 55 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/SessionCharts.tsx` | 360 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/ShimmerText.tsx` | 32 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/StatusProgressCard.tsx` |
| `components/chat/side-thread/SelectionThreadPopover.tsx` | 78 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/StatusProgressCard.tsx` | 39 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/SubagentCard.tsx` | 431 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/chat/TurnTimeline.tsx` | 481 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/VoiceInputButton.tsx` | 98 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/chat/WebResearchViews.tsx` | 475 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/TurnTimeline.tsx` |
| `components/dock/AgentFilesSection.tsx` | 177 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/dock/ArtifactsPanel.tsx` | 591 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/projects/DocumentsSection.tsx` |
| `components/dock/PlanDockPanel.tsx` | 99 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/plan/PlanPanel.tsx` |
| `components/dock/ProjectFilesSection.tsx` | 408 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/dock/PromptDebugPanel.tsx` | 371 | drop | prompt debug is not in v1 | `components/chat/ChatWorkspace.tsx` |
| `components/dock/SideThreadPanel.tsx` | 338 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/dock/StreamingContentPreview.tsx` | 56 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/dock/ArtifactsPanel.tsx` |
| `components/dock/SubagentPanel.tsx` | 287 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `components/dock/TaskPlanManagerV4.jsx` | 1785 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/dock/PlanDockPanel.tsx` |
| `components/layout/AppShell.tsx` | 209 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/MainShell.tsx` |
| `components/layout/CapabilitiesChip.tsx` | 95 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ContextBudgetBar.tsx` |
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
| `components/projects/DocumentsSection.tsx` | 443 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/dock/AgentFilesSection.tsx` |
| `components/projects/project-ui.tsx` | 151 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/projects/DocumentsSection.tsx` |
| `components/research/DeepResearchPanel.tsx` | 977 | drop | dock panel / page without pi support (memory, research) or server-only (auth, integrations) | `components/chat/ChatWorkspace.tsx` |
| `components/ui/ErrorBoundary.tsx` | 47 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/SubagentCard.tsx` |
| `components/ui/logo.tsx` | 125 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/brand/ChatBrand.tsx` |
| `components/ui/Switch.tsx` | 64 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ExportChatDialog.tsx` |
| `hooks/use-pending-session-uploads.ts` | 192 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/chat/pending-first-message.ts` |
| `hooks/use-plan-dock-state.ts` | 215 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `hooks/use-plan-execution-progress.ts` | 245 | drop | plan execution needs the server orchestrator (re-evaluate with the Plan tab) | `components/chat/ChatWorkspace.tsx` |
| `hooks/use-plan-execution-rehydrate.ts` | 159 | drop | plan execution needs the server orchestrator (re-evaluate with the Plan tab) | `components/chat/ChatWorkspace.tsx` |
| `hooks/use-voice-dictation.ts` | 195 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/VoiceInputButton.tsx` |
| `lib/api/agent-documents.ts` | 49 | rewrite | HTTP client: replaced by the `@/data/*` ports | `components/dock/AgentFilesSection.tsx` |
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
| `lib/i18n/locales/de.json` | 1869 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/en.json` | 1869 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/es.json` | 1869 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/fr.json` | 1869 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
| `lib/i18n/locales/it.json` | 1869 | prune | keep it/en and only the used keys | `lib/i18n/i18n-store.ts` |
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
| `lib/side-thread/anchor.ts` | 165 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/side-thread/use-text-selection-anchor.ts` |
| `lib/side-thread/use-side-thread-chat.ts` | 293 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/side-thread/use-side-thread-highlights.ts` | 275 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/side-thread/use-text-selection-anchor.ts` | 134 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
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
| `lib/subagent/panel-context.ts` | 33 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/SubagentCard.tsx` |
| `lib/theme/chat-theme.ts` | 46 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/SidebarProfileMenu.tsx` |
| `lib/use-conversation-transcript.ts` | 97 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/chat/ChatWorkspace.tsx` |
| `lib/uuid.ts` | 24 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `lib/shell/use-conversation-threads.ts` |
| `lib/version.ts` | 11 | prune | copy, replace next/* and @/lib/api imports, drop dead branches | `components/layout/VersionTag.tsx` |
