/**
 * Ported from AION_Agents chat-ui (`lib/extract-message-text.ts`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied as is apart from this header and the repointed import.
 */
import type { TurnSegment } from "@/domain/sse/types";

/** Plain text suitable for clipboard from an assistant message. */
export function extractAssistantCopyText(msg: {
  content: string;
  segments?: TurnSegment[];
  reasoning?: string;
}): string {
  const parts: string[] = [];
  if (msg.segments?.length) {
    for (const seg of msg.segments) {
      if (seg.kind === "text" && seg.content.trim()) parts.push(seg.content.trim());
      else if (seg.kind === "reasoning" && seg.content.trim()) parts.push(seg.content.trim());
    }
  } else {
    if (msg.reasoning?.trim()) parts.push(msg.reasoning.trim());
    if (msg.content.trim()) parts.push(msg.content.trim());
  }
  const joined = parts.join("\n\n").trim();
  return joined || msg.content.trim();
}
