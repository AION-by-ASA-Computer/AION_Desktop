/**
 * Separates what a project chat produced from the rest of the project folder.
 *
 * Why: a project chat works directly in the project folder, so the shell lists every file of the project as
 * `workspace/...`. Shown as they are, the user's own documents would all look like outputs of the chat. The whole folder
 * has its own dock tab (`ProjectFilesPanel`); "Output" and "Script" keep only the files of this chat.
 * Used by: `chat/ChatView.tsx`.
 */
import type { ChatMessage } from '@/chat/lib/chat-message'
import { findWorkspaceFile } from '@/chat/lib/workspace-path'
import type { DockArtifactItem } from '@/dock/ArtifactsPanel'
import type { SessionFileRow } from '@/domain/entities'

/**
 * The uploads, plus the working-folder files this chat wrote.
 *
 * @param files every file listed for the chat
 * @param messages feed with `generatedFiles` / `documentPreviews` already attached (`attachTurnOutputFiles`): the files
 *   made by scripts, recognised by their modification time
 * @param artifacts files the agent wrote or edited with its own tools
 */
export function filesOfChat(files: SessionFileRow[], messages: ChatMessage[], artifacts: DockArtifactItem[]): SessionFileRow[] {
  const listed = files.flatMap((f) => (f.relative_path?.startsWith('workspace/') ? [f.relative_path] : []))
  const own = new Set<string>()
  for (const m of messages) {
    for (const f of m.generatedFiles ?? []) own.add(f.rp)
    for (const p of Object.values(m.documentPreviews ?? {})) own.add(p.rp)
  }
  for (const a of artifacts) {
    const path = a.savedPath ? findWorkspaceFile(a.savedPath, listed) : undefined
    if (path) own.add(path)
  }
  return files.filter((f) => !f.relative_path?.startsWith('workspace/') || own.has(f.relative_path))
}
