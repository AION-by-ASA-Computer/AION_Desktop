/**
 * Hook that gives a component the chat exporter of the running app.
 * Used by: `MainShell` (sidebar) and `ProjectChatTree` (project page), whose chat rows offer "Esporta in PDF".
 */
import { useMemo } from 'react'
import { useData } from '@/data/data-context'
import type { ChatExporter } from '@/shell/chat-export'
import { createChatExporter } from './exporter'

/** The exporter, stable while the data ports are. */
export function useChatExporter(): ChatExporter {
  const { conversations, files, profiles } = useData()
  return useMemo(() => createChatExporter({ conversations, files, profiles }), [conversations, files, profiles])
}
