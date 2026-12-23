/**
 * Ported from AION_Agents chat-ui (`components/chat/TurnTimeline.tsx`, commit c860fcd, Apache-2.0); see docs/ui-port-manifest.md.
 * Copied with import paths rewritten to the desktop layout (ports/domain instead of the HTTP client).
 * Desktop change: `TextSegment` gets only props that keep their identity, so its `memo` really skips
 * the Markdown of finished text while a turn streams.
 */
import { lazy, Suspense, Fragment, memo, useMemo } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import { ListTodo } from "lucide-react";

import { coalesceTurnSegments } from "@/domain/sse/coalesceTurnSegments";
import { splitCompactTurn } from "@/domain/sse/splitCompactTurn";
import type { TurnSegment } from "@/domain/sse/types";
import { useT } from "@/i18n/use-t";
import type { ToolsViewMode } from "@/chat/components/WebResearchViews";
import { AssistantToolStepBlock } from "@/chat/components/WebResearchViews";
import { CompactTurnActivity } from "@/chat/components/CompactTurnActivity";
import { CodeArtifactBlock } from "@/chat/components/CodeArtifactBlock";
import { ReasoningDisclosure } from "@/chat/components/ReasoningDisclosure";
import { ShimmerText, AgentWorkingShimmer } from "@/chat/components/ShimmerText";
import { StatusProgressCard } from "@/chat/components/StatusProgressCard";
import { CodeGenerationLoader } from "@/chat/components/CodeGenerationLoader";
import { GeneratedFileCard } from "@/chat/components/GeneratedFileCard";
import { isUserFacingGeneratedFile } from "@/lib/session-file-paths";
import { artifactLanguage } from "@/lib/artifacts";
import { isScriptLikeTitle } from "@/domain/sse/filePreviewTools";
import { sessionDownloadUrl, sessionOpenFile, sessionSaveCopy } from "@/chat/api-shim";
import { markdownCodeComponents } from "@/chat/markdown/markdownCodeComponents";
import { rehypeBreakableCells } from "@/chat/markdown/rehypeBreakableCells";
import { LOCAL_PATH_TAG, rehypeLocalPaths } from "@/chat/markdown/rehypeLocalPaths";
import { markdownUrlTransform } from "@/chat/markdown/localPathLinks";
import { LocalPathText } from "@/chat/components/LocalPathText";
import { SafeErrorBoundary } from "@/components/ui/ErrorBoundary";
import { AgentStepLabel, agentStepLabelPositions } from "@/chat/components/AgentStepLabel";
import { ElicitationCard } from "@/chat/components/ElicitationCard";
import { QuestionCard } from "@/chat/components/QuestionCard";
import { appliedDocuments } from "@/chat/lib/applied-documents";
import type { DocumentPreview } from "@/chat/lib/chat-message";
import { pathKey, samePath } from "@/chat/lib/workspace-path";
import { AppliedDocuments } from "@/chat/components/AppliedDocuments";
import { resolveTurnOutcomeMessage } from "@/domain/sse/turnOutcomeMessage";

type Props = {
  segments: TurnSegment[];
  toolsView: ToolsViewMode;
  streaming?: boolean;
  conversationId?: string;
  isPlanArtifact?: (art: { identifier: string; type?: string; title?: string }, buffer: string) => boolean;
  renderMarkdownLink?: React.ComponentProps<typeof ReactMarkdown>["components"] extends infer C
  ? C extends { a?: infer A }
  ? A
  : never
  : never;
  formatTextWithCitations?: (text: string, messageId?: string) => string;
  messageId?: string;
  /**
   * Desktop addition (Phase 5, docs/piano-fase-5-dock.md T4): clicking a generated-file card opens
   * the file in the right dock's file tab. Threaded from `ChatView` (dockState.openFilePreview).
   */
  onOpenFile?: (conversationId: string, relativePath: string) => void;
  /** Desktop addition: files that preview the applied documents (absent in a live turn: not listed yet). */
  documentPreviews?: Record<string, DocumentPreview>;
};

/** Default citation formatter: a module constant, because a new function would defeat `TextSegment`'s memo. */
const plainText = (text: string) => text;

export function TurnTimeline({
  segments,
  toolsView,
  streaming = false,
  conversationId,
  isPlanArtifact,
  renderMarkdownLink,
  formatTextWithCitations = plainText,
  messageId,
  onOpenFile,
  documentPreviews,
}: Props) {
  const t = useT();
  const displaySegments = coalesceTurnSegments(segments);
  if (!displaySegments.length) return null;

  // Desktop addition: a file the agent wrote and then put in place with `apply_file` is the same document as
  // the card of `AppliedDocuments`, so it does not get a second one.
  const appliedSources = appliedDocuments(displaySegments).flatMap((d) => (d.source ? [pathKey(d.source)] : []));
  const isAppliedSource = (savedPath?: string | null) =>
    Boolean(savedPath) && appliedSources.some((source) => samePath(source, pathKey(savedPath as string)));

  const isCompact = toolsView === "compact";
  const lastSeg = displaySegments[displaySegments.length - 1];
  // While a question waits for the user the agent is not "thinking": no working shimmer under the card.
  const waitingForUser = lastSeg?.kind === "elicitation" && Boolean(lastSeg.questions) && lastSeg.status === "pending";

  // Compact mode: process trail (reasoning/tools + interleaved working notes) vs final answer.
  if (isCompact) {
    const { process: prepSegments, output: outputSegments } = splitCompactTurn(
      displaySegments,
      { streaming },
    );

    return (
      <div className="space-y-2.5">
        {prepSegments.length > 0 && (
          <CompactTurnActivity
            segments={prepSegments}
            streaming={streaming && outputSegments.length === 0}
            messageId={messageId}
            conversationId={conversationId}
            isPlanArtifact={isPlanArtifact}
          />
        )}

        {outputSegments.map((seg, idx) => {
          const isLast = idx === outputSegments.length - 1;
          if (seg.kind === "artifact") {
            const planCheck = isPlanArtifact
              ? isPlanArtifact(
                { identifier: seg.id, type: seg.artType, title: seg.title },
                seg.buffer,
              )
              : false;
            if (planCheck || isAppliedSource(seg.savedPath)) return null;
            if (isUserFacingGeneratedFile(seg.savedPath || seg.title)) {
              return (
                <div key={seg.id} className="mt-2.5 max-w-xl">
                  <GeneratedFileCard
                    filename={seg.title || seg.savedPath || "document"}
                    downloadUrl={
                      (seg.savedPath && conversationId
                        ? sessionDownloadUrl(conversationId, seg.savedPath)
                        : undefined) ?? undefined
                    }
                    onOpen={
                      seg.savedPath && conversationId && onOpenFile
                        ? () => onOpenFile(conversationId, seg.savedPath as string)
                        : undefined
                    }
                    onOpenExternal={
                      (seg.savedPath && conversationId
                        ? sessionOpenFile(conversationId, seg.savedPath)
                        : undefined) ?? undefined
                    }
                  />
                </div>
              );
            }
            const artifactStreaming = streaming && isLast && !seg.savedPath;
            return (
              <CodeArtifactBlock
                key={seg.id}
                id={`artifact-${seg.id}`}
                title={seg.title || seg.id}
                language={artifactLanguage(seg.artType, seg.savedPath || "")}
                code={seg.buffer}
                savedPath={seg.savedPath}
                downloadUrl={
                  (seg.savedPath && conversationId
                    ? sessionDownloadUrl(conversationId, seg.savedPath)
                    : undefined) ?? undefined
                }
                onSave={
                  seg.savedPath && conversationId
                    ? sessionSaveCopy(conversationId, seg.savedPath) ?? undefined
                    : undefined
                }
                execution={seg.execution}
                defaultOpen={!planCheck && !seg.savedPath}
                streaming={artifactStreaming}
              />
            );
          }
          if (seg.kind === "chart") {
            return seg.chart ? <ChartSegmentBlock key={seg.id} chart={seg.chart} /> : null;
          }
          if (seg.kind === "elicitation") {
            if (seg.questions) return <QuestionCard key={seg.id} seg={{ ...seg, questions: seg.questions }} conversationId={conversationId} />;
            return (
              <ElicitationCard key={seg.id} seg={seg} conversationId={conversationId} toolsView={toolsView} />
            );
          }
          if (seg.kind === "text" && Boolean(seg.content)) {
            return (
              <div key={seg.id} className="prose-chat">
                <TextSegment
                  content={seg.content.trimStart()}
                  streaming={streaming}
                  isLast={isLast}
                  renderMarkdownLink={renderMarkdownLink}
                  formatTextWithCitations={formatTextWithCitations}
                  messageId={messageId}
                />
              </div>
            );
          }
          return null;
        })}

        {/* Documents put in place in this turn: one card each to read, open, save and restore. */}
        <AppliedDocuments
          segments={displaySegments}
          conversationId={conversationId}
          previews={documentPreviews}
          onOpenFile={onOpenFile}
        />

        {streaming &&
          prepSegments.length === 0 &&
          !waitingForUser &&
          (!lastSeg || lastSeg.kind !== "text" || !lastSeg.content) ? (
          <AgentWorkingShimmer label={t("chat.agent_status.thinking")} className="mt-1" />
        ) : null}
      </div>
    );
  }

  // Full tools view only: a "step N" label above the first visible block of
  // each agent step, to show where a new LLM call starts (debug aid, see the
  // llm_step SSE event). Blocks of the same step share one label.
  const blocks = displaySegments.map((seg, idx) => renderSegment(seg, idx));
  const stepLabels =
    toolsView === "full" ? agentStepLabelPositions(displaySegments, blocks) : null;

  return (
    <div className="space-y-2.5">
      {displaySegments.map((seg, idx) => {
        const step = stepLabels?.get(idx);
        if (step === undefined) return blocks[idx];
        return (
          <Fragment key={`step-${seg.id}`}>
            <AgentStepLabel step={step} />
            {blocks[idx]}
          </Fragment>
        );
      })}
      {/* Documents put in place in this turn: one card each to read, open, save and restore. */}
      <AppliedDocuments
          segments={displaySegments}
          conversationId={conversationId}
          previews={documentPreviews}
          onOpenFile={onOpenFile}
        />
      {streaming &&
        displaySegments.length > 0 &&
        !waitingForUser &&
          (!lastSeg || lastSeg.kind !== "text" || !lastSeg.content) ? (
        <AgentWorkingShimmer label={t("chat.agent_status.thinking")} className="mt-1" />
      ) : null}
    </div>
  );

  /** Render one segment of the non-compact views (hidden / partial / full). */
  function renderSegment(seg: TurnSegment, idx: number): React.ReactNode {
        const isLast = idx === displaySegments.length - 1;
        if (seg.kind === "generating") {
          const scriptLike = isScriptLikeTitle(seg.title);
          if (seg.target === "plan") {
            return (
              <StatusProgressCard
                key={seg.id}
                icon={ListTodo}
                title={t("chat.generating.plan")}
                subtitle={t("chat.tool.waiting")}
              />
            );
          }
          return (
            <CodeGenerationLoader
              key={seg.id}
              title={seg.title}
              isScript={scriptLike}
            />
          );
        }
        if (seg.kind === "chart") {
          return seg.chart ? <ChartSegmentBlock key={seg.id} chart={seg.chart} /> : null;
        }
        if (seg.kind === "elicitation") {
          if (seg.questions) return <QuestionCard key={seg.id} seg={{ ...seg, questions: seg.questions }} conversationId={conversationId} />;
          return <ElicitationCard key={seg.id} seg={seg} conversationId={conversationId} toolsView={toolsView} />;
        }
        if (seg.kind === "status") {
          const warn = seg.tone === "warning";
          const statusText = resolveTurnOutcomeMessage(
            t,
            seg.content,
            seg.outcomeCode,
            seg.outcomeDetails,
          );
          return (
            <div
              key={seg.id}
              className={
                warn
                  ? "rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-900 dark:text-amber-100"
                  : "rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
              }
              role="status"
              aria-live="polite"
            >
              {streaming && isLast ? (
                <ShimmerText className="text-xs">{statusText}</ShimmerText>
              ) : (
                statusText
              )}
            </div>
          );
        }
        if (seg.kind === "reasoning") {
          const reasoningStreaming = streaming && isLast && seg.kind === "reasoning";
          return (
            <ReasoningDisclosure
              key={seg.id}
              content={seg.content}
              streaming={reasoningStreaming}
            />
          );
        }
        if (seg.kind === "tool") {
          if (seg.name === "thinking") {
            if (seg.status === "running") {
              return <AgentWorkingShimmer key={seg.id} />;
            }
            return null;
          }

          if ((seg as any).masked === "minimum") {
            return (
              <AssistantToolStepBlock
                key={seg.id}
                name={seg.name}
                input={seg.input}
                output={seg.output}
                isError={seg.isError}
                status={seg.status}
                toolsView={toolsView}
                tokens_in={seg.tokens_in}
                tokens_out={seg.tokens_out}
                masked={(seg as any).masked}
              />
            );
          }

          if (toolsView === "hidden") {
            if (seg.status === "running") {
              return (
                <div
                  key={seg.id}
                  className="rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-xs"
                  role="status"
                  aria-live="polite"
                >
                  <ShimmerText className="text-xs">
                    {t("chat.tool.running", { name: seg.name })}
                  </ShimmerText>
                </div>
              );
            }
            return null;
          }

          return (
            <AssistantToolStepBlock
              key={seg.id}
              name={seg.name}
              input={seg.input}
              output={seg.output}
              isError={seg.isError}
              status={seg.status}
              toolsView={toolsView}
              tokens_in={seg.tokens_in}
              tokens_out={seg.tokens_out}
            />
          );
        }
        if (seg.kind === "artifact") {
          const planCheck = isPlanArtifact
            ? isPlanArtifact(
              { identifier: seg.id, type: seg.artType, title: seg.title },
              seg.buffer,
            )
            : false;
          if (planCheck || isAppliedSource(seg.savedPath)) return null;
          if (isUserFacingGeneratedFile(seg.savedPath || seg.title)) {
            return (
              <div key={seg.id} className="mt-2.5 max-w-xl">
                <GeneratedFileCard
                  filename={seg.title || seg.savedPath || "document"}
                  downloadUrl={
                    (seg.savedPath && conversationId
                      ? sessionDownloadUrl(conversationId, seg.savedPath)
                      : undefined) ?? undefined
                  }
                  onOpen={
                    seg.savedPath && conversationId && onOpenFile
                      ? () => onOpenFile(conversationId, seg.savedPath as string)
                      : undefined
                  }
                  onOpenExternal={
                    (seg.savedPath && conversationId
                      ? sessionOpenFile(conversationId, seg.savedPath)
                      : undefined) ?? undefined
                  }
                />
              </div>
            );
          }
          const artifactStreaming =
            streaming && isLast && !seg.savedPath;
          return (
            <CodeArtifactBlock
              key={seg.id}
              id={`artifact-${seg.id}`}
              title={seg.title || seg.id}
              language={artifactLanguage(seg.artType, seg.savedPath || "")}
              code={seg.buffer}
              savedPath={seg.savedPath}
              downloadUrl={
                (seg.savedPath && conversationId
                  ? sessionDownloadUrl(conversationId, seg.savedPath)
                  : undefined) ?? undefined
              }
              onSave={
                seg.savedPath && conversationId
                  ? sessionSaveCopy(conversationId, seg.savedPath) ?? undefined
                  : undefined
              }
              execution={seg.execution}
              defaultOpen={!planCheck && !seg.savedPath}
              streaming={artifactStreaming}
            />
          );
        }
        if (seg.kind === "text" && Boolean(seg.content)) {
          return (
            <div key={seg.id} className="prose-chat">
              <TextSegment
                content={seg.content.trimStart()}
                streaming={streaming}
                isLast={isLast}
                renderMarkdownLink={renderMarkdownLink}
                formatTextWithCitations={formatTextWithCitations}
                messageId={messageId}
              />
            </div>
          );
        }
        return null;
  }
}

export { AgentWorkingShimmer } from "@/chat/components/ShimmerText";

/** The chart library is large and most chats have no chart: loaded with the first one. */
const ChartBlock = lazy(() => import("@/chat/components/SessionCharts").then((m) => ({ default: m.ChartBlock })));

/**
 * Chart segment: isolated in an error boundary so a malformed payload never breaks the turn. While the library loads
 * an empty box of about the same size holds its place, so the text below does not jump.
 */
function ChartSegmentBlock({ chart }: { chart: NonNullable<Extract<TurnSegment, { kind: "chart" }>["chart"]> }) {
  return (
    <SafeErrorBoundary fallback={null}>
      <Suspense fallback={<div aria-hidden className="my-2 aspect-[2/1] max-h-[420px] min-h-[220px] w-full" />}>
        <ChartBlock chart={chart} className="my-2" />
      </Suspense>
    </SafeErrorBoundary>
  );
}

const TextSegment = memo(function TextSegment({
  content,
  streaming,
  isLast,
  renderMarkdownLink,
  formatTextWithCitations,
  messageId,
}: {
  content: string;
  streaming: boolean;
  isLast: boolean;
  renderMarkdownLink: any;
  formatTextWithCitations: (text: string, messageId?: string) => string;
  messageId?: string;
}) {
  const components = useMemo(() => ({
    table: ({ node: _node, ...props }: any) => (
      <div className="table-wrapper">
        <table {...props} />
      </div>
    ),
    ...markdownCodeComponents({ streaming: streaming && isLast }),
    ...(renderMarkdownLink ? { a: renderMarkdownLink } : {}),
    [LOCAL_PATH_TAG]: LocalPathText,
  }), [streaming, isLast, renderMarkdownLink]);

  // Long-path table cells are marked first, before KaTeX expands the math.
  const rehypePlugins = useMemo(
    () => [rehypeBreakableCells, rehypeLocalPaths, [rehypeKatex, { throwOnError: false, strict: false }]] as any,
    [],
  );

  return (
    <SafeErrorBoundary
      fallback={
        <div className="whitespace-pre-wrap text-sm leading-relaxed text-foreground">
          {formatTextWithCitations(content, messageId)}
        </div>
      }
    >
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={rehypePlugins}
        disallowedElements={["script"]}
        unwrapDisallowed
        urlTransform={markdownUrlTransform}
        components={components}
      >
        {formatTextWithCitations(content, messageId)}
      </ReactMarkdown>
    </SafeErrorBoundary>
  );
});
