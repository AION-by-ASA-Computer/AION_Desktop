/**
 * "Documenti" tab of the project side panel: the files of the project folder, as the agent sees them.
 *
 * Adapted from AION_Agents chat-ui (`components/projects/DocumentsSection.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. On the web the documents are uploads stored by the
 * server; here they are the real files of the project folder on the user's computer, so the section
 * changes accordingly:
 * - the list is a scan of the folder (`projects.scan`), run when the tab opens and again every few
 *   seconds while a PDF is being extracted; the folder is not watched, so files added in Finder /
 *   Explorer appear on the next scan (opening the tab, the "Aggiorna" button, the next chat turn);
 * - "Aggiungi file" (picker or drag & drop) copies files into the folder (`projects.upload`, never
 *   overwriting: a taken name gets a suffix);
 * - there is no download or delete: "Mostra nella cartella" selects the file in the file manager
 *   (`projects.reveal`), where the user manages their files as usual;
 * - each row says whether the agent can read the file: text files directly, PDFs once their text is
 *   extracted, other formats (images, Office documents) not yet.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react'
import { AlertTriangle, File, FileText, FolderOpen, Loader2, RefreshCw, Upload } from 'lucide-react'

import { useData } from '@/data/data-context'
import type { Project, ProjectFile, ProjectScan } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { SectionHeading } from './ProjectMark'
import { formatSize, iconBtn, projectErrorText, secondaryBtn } from './project-ui'

/** Poll interval while at least one PDF is queued or being extracted. */
export const POLL_MS = 3000

type T = ReturnType<typeof useT>

/** File name and parent folder of a relative path ("a/b/c.pdf" → ["c.pdf", "a/b"]). */
function splitPath(path: string): [string, string] {
  const at = path.lastIndexOf('/')
  return at < 0 ? [path, ''] : [path.slice(at + 1), path.slice(0, at)]
}

/** Second line of a row: folder, size and what the agent can do with the file. */
function fileMeta(t: T, f: ProjectFile): { text: string; warn: boolean } {
  const [, dir] = splitPath(f.path)
  const status =
    f.status === 'failed'
      ? t(`desktop.projects.doc_error.${f.error ?? 'failed'}`)
      : t(`desktop.projects.doc_status.${f.status}`)
  return {
    text: [dir, formatSize(f.size), status].filter(Boolean).join(' · '),
    warn: f.status === 'failed' || f.status === 'unsupported',
  }
}

/** Icon of a row: spinner while extracting, warning on failure, else by kind (PDF red, text blue). */
function FileIcon({ file }: { file: ProjectFile }) {
  if (file.status === 'pending' || file.status === 'processing') {
    return <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />
  }
  if (file.status === 'failed') return <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400" aria-hidden />
  if (file.kind === 'pdf') return <FileText className="h-4 w-4 text-red-600 dark:text-red-400" aria-hidden />
  if (file.kind === 'text') return <FileText className="h-4 w-4 text-sky-600 dark:text-sky-400" aria-hidden />
  return <File className="h-4 w-4 text-muted-foreground" aria-hidden />
}

/** The tab content for `project`. */
export function DocumentsSection({ project }: { project: Project }) {
  const t = useT()
  const { projects } = useData()
  const [scan, setScan] = useState<ProjectScan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [uploading, setUploading] = useState<string | null>(null)
  const [uploadErrors, setUploadErrors] = useState<string[]>([])
  const [dragOver, setDragOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const slug = project.slug

  const load = useCallback(async () => {
    try {
      setScan(await projects.scan(slug))
      setError(null)
    } catch (err) {
      setError(projectErrorText(err, t))
    }
  }, [projects, slug, t])

  // Scan when the tab opens (and when the project is relinked to another folder).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- scan on mount / folder change
    void load()
  }, [load, project.root_path])

  // While PDFs wait for their text, scan again periodically so their rows turn "ready".
  const extracting = scan?.files.some((f) => f.status === 'pending' || f.status === 'processing') ?? false
  useEffect(() => {
    if (!extracting) return
    const timer = window.setInterval(() => void load(), POLL_MS)
    return () => window.clearInterval(timer)
  }, [extracting, load])

  /** Copies the files into the project folder one after the other, then scans again. */
  const uploadFiles = async (files: globalThis.File[]) => {
    if (files.length === 0) return
    setUploadErrors([])
    const errors: string[] = []
    for (const file of files) {
      setUploading(file.name)
      try {
        await projects.upload(slug, file.name, new Uint8Array(await file.arrayBuffer()))
      } catch (err) {
        errors.push(`${file.name}: ${projectErrorText(err, t)}`)
      }
    }
    setUploading(null)
    setUploadErrors(errors)
    await load()
  }

  /** Selects a file in the file manager (or opens the folder without `path`). */
  const reveal = (path?: string) => {
    projects.reveal(slug, path).catch((err) => setError(projectErrorText(err, t)))
  }

  // Drop zone: only file drags light it up (a chat row dragged across the page must not).
  const isFileDrag = (e: DragEvent) => e.dataTransfer?.types?.includes('Files') ?? false
  const dropProps = project.missing
    ? {}
    : {
        onDragOver: (e: DragEvent) => {
          if (!isFileDrag(e)) return
          e.preventDefault()
          setDragOver(true)
        },
        onDragLeave: () => setDragOver(false),
        onDrop: (e: DragEvent) => {
          if (!isFileDrag(e)) return
          e.preventDefault()
          setDragOver(false)
          void uploadFiles(Array.from(e.dataTransfer.files))
        },
      }

  const files = scan?.files ?? []

  return (
    <section>
      {/* Add files: picker or drag & drop, copied into the project folder. */}
      {!project.missing ? (
        <div className="px-4 pt-4">
          <button
            type="button"
            {...dropProps}
            onClick={() => inputRef.current?.click()}
            disabled={uploading !== null}
            className={cn(
              'focus-ring flex w-full flex-col items-center gap-1.5 rounded-2xl border border-dashed px-4 py-6 text-center transition',
              dragOver
                ? 'border-primary/60 bg-primary/5'
                : 'border-border hover:border-zinc-400 hover:bg-muted/40 dark:border-white/15 dark:hover:bg-zinc-800/40',
            )}
          >
            {uploading ? (
              <>
                <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden />
                <span className="text-xs text-muted-foreground">{t('projects_ws.docs_uploading', { name: uploading })}</span>
              </>
            ) : (
              <>
                <Upload className="h-5 w-5 text-muted-foreground" aria-hidden />
                <span className="text-sm font-medium text-foreground">{t('projects_ws.docs_drop')}</span>
                <span className="text-[11px] text-muted-foreground">{t('desktop.projects.docs_drop_hint')}</span>
              </>
            )}
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const picked = Array.from(e.target.files ?? [])
              e.target.value = ''
              void uploadFiles(picked)
            }}
          />
        </div>
      ) : null}

      <SectionHeading
        icon={<FileText className="h-4 w-4" aria-hidden />}
        title={t('desktop.projects.docs_in_folder')}
        count={scan ? files.length : undefined}
        action={
          <div className="flex items-center">
            <button
              type="button"
              className={cn(iconBtn, 'h-8 w-8')}
              title={t('desktop.projects.refresh')}
              aria-label={t('desktop.projects.refresh')}
              onClick={() => void load()}
            >
              <RefreshCw className="h-4 w-4" aria-hidden />
            </button>
            {!project.missing ? (
              <button
                type="button"
                className={cn(iconBtn, 'h-8 w-8')}
                title={t('desktop.projects.open_folder')}
                aria-label={t('desktop.projects.open_folder')}
                onClick={() => reveal()}
              >
                <FolderOpen className="h-4 w-4" aria-hidden />
              </button>
            ) : null}
          </div>
        }
      />

      {error ? (
        <p className="px-5 pb-4 text-xs text-destructive">{error}</p>
      ) : scan === null ? (
        <p className="px-5 pb-5 text-xs text-muted-foreground">{t('projects_ws.loading')}</p>
      ) : files.length === 0 ? (
        <p className="px-5 pb-5 text-xs text-muted-foreground">{t('desktop.projects.docs_empty')}</p>
      ) : (
        <ul className="px-2 pb-2">
          {files.map((f) => {
            const [name] = splitPath(f.path)
            const meta = fileMeta(t, f)
            return (
              <li key={f.path} className="group flex items-center gap-3 rounded-xl px-3 py-2 hover:bg-muted/40 dark:hover:bg-zinc-800/30">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 dark:bg-zinc-800">
                  <FileIcon file={f} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-foreground" title={f.path}>
                    {name}
                  </p>
                  <p
                    className={cn('truncate text-[11px]', meta.warn ? 'text-amber-700 dark:text-amber-400' : 'text-muted-foreground')}
                    title={meta.text}
                  >
                    {meta.text}
                  </p>
                </div>
                <button
                  type="button"
                  className={cn(iconBtn, 'h-8 w-8 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100')}
                  title={t('desktop.projects.reveal_file')}
                  aria-label={`${t('desktop.projects.reveal_file')}: ${name}`}
                  onClick={() => reveal(f.path)}
                >
                  <FolderOpen className="h-4 w-4" aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {scan?.truncated ? (
        <p className="px-5 pb-3 text-[11px] text-muted-foreground">{t('desktop.projects.docs_truncated', { count: files.length })}</p>
      ) : null}

      {uploadErrors.length > 0 ? (
        <div className="space-y-1 px-5 pb-3">
          {uploadErrors.map((e, i) => (
            <p key={i} className="text-xs text-destructive">
              {e}
            </p>
          ))}
        </div>
      ) : null}

      {/* What the list means for the agent: it reads these files in every chat of the project. */}
      <p className="border-t border-border/60 px-5 py-3 text-[11px] text-muted-foreground dark:border-white/10">
        {t('desktop.projects.docs_footer')}
      </p>
      {/* Empty folder: offer to open it, so the user can put files there from the file manager. */}
      {files.length === 0 && scan && !project.missing ? (
        <div className="px-5 pb-4">
          <button type="button" className={secondaryBtn} onClick={() => reveal()}>
            <FolderOpen className="h-3.5 w-3.5" aria-hidden />
            {t('desktop.projects.open_folder')}
          </button>
        </div>
      ) : null}
    </section>
  )
}
