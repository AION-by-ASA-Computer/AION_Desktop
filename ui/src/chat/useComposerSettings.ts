/**
 * Per-chat composer settings (model, thinking, tools view) with persistence.
 *
 * Role: resolves the settings once the conversation row is known (chat metadata → last choice →
 * defaults, see `composer-settings.ts`) and persists every change twice: as the chat's metadata
 * (so reopening the chat restores it) and as the "last choice" in localStorage (so new chats start
 * from it). Mirrors the settings effects of the vendor `ChatWorkspace`.
 * Used by: `ChatView`.
 */
import { useCallback, useEffect, useRef, useState } from 'react'

import {
  METADATA_KEYS,
  rememberComposerSettings,
  resolveComposerSettings,
  type ComposerSettings,
} from '@/chat/lib/composer-settings'
import { useData } from '@/data/data-context'
import type { ConversationSummary } from '@/domain/entities'

/**
 * @param conversationId the open chat
 * @param conversation its row (null for a brand-new chat or while loading)
 * @param loading true until the conversation finished loading, so metadata is not resolved too early
 * @returns the current settings and a patch function
 */
export function useComposerSettings(
  conversationId: string,
  conversation: ConversationSummary | null,
  loading: boolean,
): { settings: ComposerSettings; update: (patch: Partial<ComposerSettings>) => void } {
  const { conversations } = useData()
  const [settings, setSettings] = useState<ComposerSettings>(() => resolveComposerSettings(undefined))
  // The metadata is applied once per opened chat; later edits are the user's own.
  const resolvedRef = useRef(false)

  useEffect(() => {
    if (loading || resolvedRef.current) return
    resolvedRef.current = true
    setSettings(resolveComposerSettings(conversation?.metadata))
  }, [loading, conversation])

  const update = useCallback(
    (patch: Partial<ComposerSettings>) => {
      setSettings((prev) => ({ ...prev, ...patch }))
      rememberComposerSettings(patch)
      // Only the per-chat keys go to the metadata; the tools view is a device preference.
      const metadata: Record<string, unknown> = {}
      if (patch.thinkingEnabled !== undefined) metadata[METADATA_KEYS.thinkingEnabled] = patch.thinkingEnabled
      if (patch.effort !== undefined) metadata[METADATA_KEYS.effort] = patch.effort
      if (patch.agentMode !== undefined) {
        // Same keys as the vendor chat (`agent_mode`, plus the boolean `plan_mode` flag).
        metadata[METADATA_KEYS.agentMode] = patch.agentMode
        metadata.plan_mode = patch.agentMode === 'plan'
      }
      if (patch.model !== undefined) metadata[METADATA_KEYS.model] = patch.model ?? '__default__'
      if (Object.keys(metadata).length > 0) {
        // Best effort: losing the per-chat copy is harmless (the last choice is still remembered).
        void conversations.updateMetadata(conversationId, metadata).catch(() => {})
      }
    },
    [conversations, conversationId],
  )

  return { settings, update }
}
