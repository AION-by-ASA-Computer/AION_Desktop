/**
 * Ported from AION_Agents chat-ui (`lib/markdown/markdownCodeComponents.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied with import paths rewritten to the desktop layout (ports/domain instead of the HTTP client).
 */
import type { Components } from "react-markdown";
import { MarkdownCodeBlock } from "@/chat/components/MarkdownCodeBlock";
import { MermaidBlock } from "@/chat/components/MermaidBlock";

type MarkdownCodeOptions = {
  streaming?: boolean;
  variant?: "default" | "quiet";
};

export function markdownCodeComponents(opts: MarkdownCodeOptions = {}): Partial<Components> {
  return {
    pre: ({ children }) => <>{children}</>,
    code: ({ className, children, ...props }) => {
      const match = /language-(\w+)/.exec(className || "");
      const lang = match ? match[1] : "";
      const isInline = !match;
      const codeContent = String(children).replace(/\n$/, "");

      if (isInline) {
        return (
          <code
            className="rounded-md bg-muted/80 px-1.5 py-0.5 font-mono text-[0.88em] text-foreground ring-1 ring-border/50"
            {...props}
          >
            {children}
          </code>
        );
      }

      if (lang === "mermaid") {
        return <MermaidBlock code={codeContent} isStreaming={Boolean(opts.streaming)} />;
      }

      return (
        <MarkdownCodeBlock
          language={lang || "text"}
          code={codeContent}
          streaming={opts.streaming}
          variant={opts.variant}
        />
      );
    },
  };
}
