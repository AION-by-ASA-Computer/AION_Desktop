/**
 * Builds the PDF of a chat ("Esporta in PDF" in the menu of a chat).
 *
 * Role: the desktop counterpart of the AION server route `GET /conversations/{id}/export.pdf`. It collects the
 * chat through the data ports, decides what goes in (`document.ts`), converts the pictures and has the
 * worker lay out the pages (`render.ts`). Everything stays on the computer.
 * Used by: `use-chat-exporter.ts`, which gives it to the sidebar and to the project page.
 */
import bold from 'dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf?url'
import boldItalic from 'dejavu-fonts-ttf/ttf/DejaVuSans-BoldOblique.ttf?url'
import italic from 'dejavu-fonts-ttf/ttf/DejaVuSans-Oblique.ttf?url'
import regular from 'dejavu-fonts-ttf/ttf/DejaVuSans.ttf?url'
import monoBold from 'dejavu-fonts-ttf/ttf/DejaVuSansMono-Bold.ttf?url'
import mono from 'dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf?url'
import type { AppData } from '@/data'
import type { SessionFileRow } from '@/domain/entities'
import { ChatExportEmptyError, type ChatExporter } from '@/shell/chat-export'
import { buildChatExport, type ChatExportDocument } from './document'
import { imagePreview } from './image-preview'
import { fileCategory } from './labels'
import type { PdfWorkerReply } from './pdf.worker'
import type { ExportFonts, ImagePreview, RenderInput } from './render'

/** The ports the export reads. */
export type ExportPorts = Pick<AppData, 'conversations' | 'files' | 'profiles'>

/** Larger pictures get no preview; they are still in the list of files. */
const PREVIEW_MAX_BYTES = 8 * 1024 * 1024
/** Enough for any real chat, and it keeps the PDF and the memory within reason. */
const MAX_PREVIEWS = 60

const FONT_URLS: Record<keyof ExportFonts, string> = { regular, bold, italic, boldItalic, mono, monoBold }

/** Reads the fonts, which ship with the app as separate files so that only an export loads them. */
async function loadFonts(signal: AbortSignal): Promise<ExportFonts> {
  const entries = await Promise.all(
    Object.entries(FONT_URLS).map(async ([key, url]) => {
      const response = await fetch(url, { signal })
      if (!response.ok) throw new Error(`font not available: ${url}`)
      return [key, new Uint8Array(await response.arrayBuffer())] as const
    }),
  )
  return Object.fromEntries(entries) as unknown as ExportFonts
}

/** Previews of the uploaded and generated pictures that are still on disk, by path. */
async function loadPreviews(files: ExportPorts['files'], conversationId: string, doc: ChatExportDocument, signal: AbortSignal) {
  const images = [...doc.uploadedFiles, ...doc.generatedFiles]
    .filter((f) => f.available && fileCategory(f) === 'images' && (f.sizeBytes ?? 0) <= PREVIEW_MAX_BYTES)
    .slice(0, MAX_PREVIEWS)
  const previews: Record<string, ImagePreview> = {}
  // One at a time: decoding many photos together could take gigabytes.
  for (const file of images) {
    signal.throwIfAborted()
    // A picture that cannot be read costs its preview, not the export.
    const bytes = await files.readBytes(conversationId, file.path).catch(() => null)
    const preview = bytes && (await imagePreview(bytes))
    if (preview) previews[file.path] = preview
  }
  return previews
}

/** Lays out the document in a worker; aborting stops it at once. */
function renderInWorker(input: RenderInput, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./pdf.worker.ts', import.meta.url), { type: 'module' })
    const end = () => {
      worker.terminate()
      signal.removeEventListener('abort', onAbort)
    }
    const onAbort = () => {
      end()
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort)
    worker.onmessage = (event: MessageEvent<PdfWorkerReply>) => {
      end()
      if ('bytes' in event.data) resolve(event.data.bytes)
      else reject(new Error(event.data.error))
    }
    worker.onerror = (event) => {
      end()
      reject(new Error(event.message || 'the PDF worker did not start'))
    }
    worker.postMessage(input)
  })
}

/**
 * Creates the exporter of the app.
 *
 * @param render lays out the document; replaced in tests, where there are no workers
 */
export function createChatExporter(ports: ExportPorts, render: typeof renderInWorker = renderInWorker): ChatExporter {
  const { conversations, files, profiles } = ports
  return async (conversationId, options, signal) => {
    const list = (folder: string): Promise<SessionFileRow[]> =>
      // Without the listing the text is still worth exporting: the files just show as unavailable.
      files.listFiles(conversationId, folder).catch(() => [])
    const [summary, messages, uploads, workspace] = await Promise.all([
      conversations.get(conversationId),
      conversations.history(conversationId),
      list('uploads'),
      list('workspace'),
    ])
    // The agent may have been deleted; its chats remain.
    const agent = summary?.profile_slug ? await profiles.get(summary.profile_slug).catch(() => null) : null
    const doc = buildChatExport({
      title: summary?.title,
      agentName: agent?.name || 'AION',
      createdAt: summary?.created_at ?? messages[0]?.created_at,
      exportedAt: new Date().toISOString(),
      messages,
      files: [...uploads, ...workspace],
      inProject: Boolean(summary?.project_slug),
      options: { includeReasoning: options.includeReasoning, includeTools: options.includeTools },
    })
    if (doc.turns.length === 0) throw new ChatExportEmptyError()
    const [fonts, previews] = await Promise.all([loadFonts(signal), loadPreviews(files, conversationId, doc, signal)])
    signal.throwIfAborted()
    const bytes = await render({ doc, fonts, previews, lang: options.lang, timeZone: options.timeZone }, signal)
    return new Blob([bytes], { type: 'application/pdf' })
  }
}
