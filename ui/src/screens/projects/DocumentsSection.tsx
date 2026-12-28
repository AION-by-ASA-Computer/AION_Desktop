/**
 * The files of the project folder, as the agent sees them: "Documenti" tab of the project side panel, and "Progetto" tab
 * of the dock in the chats of a project (`dock/ProjectFilesPanel`), where a click opens the file.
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
 *
 * Layout: the files are shown as the real folder tree of the project (collapsible folders, files
 * inside them), not as one flat list, so the section mirrors what the user sees in Finder / Explorer.
 * The UI is kept quiet: a file row only shows its name and size, and a status appears only when it
 * needs attention (extraction running, failed, not readable). The whole section is the drop target;
 * there is no big dashed box taking space above the list.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import { AlertTriangle, ChevronRight, Folder, FolderOpen, Loader2, RefreshCw, Upload } from 'lucide-react'

import { useData } from '@/data/data-context'
import type { Project, ProjectFile, ProjectScan } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { getFileMeta } from '@/chat/lib/file-meta'
import { PanelHeading, panelActionCls } from '@/components/panel/PanelHeading'
import { formatSize, iconBtn, projectErrorText } from './project-ui'

/** Poll interval while at least one PDF is queued or being extracted. */
export const POLL_MS = 3000

type T = ReturnType<typeof useT>

/** File name and parent folder of a relative path ("a/b/c.pdf" → ["c.pdf", "a/b"]). */
function splitPath(path: string): [string, string] {
  const at = path.lastIndexOf('/')
  return at < 0 ? [path, ''] : [path.slice(at + 1), path.slice(0, at)]
}

/** A folder of the project tree: its sub-folders, its direct files and totals over everything below. */
interface FolderNode {
  name: string
  /** Relative path from the project folder ("" for the root). */
  path: string
  folders: FolderNode[]
  files: ProjectFile[]
  /** Number of files in this folder and all its sub-folders. */
  count: number
  /** Some file below this folder is being extracted or failed: flagged even when the folder is collapsed. */
  busy: boolean
  failed: boolean
}

/**
 * Builds the folder tree from the flat list of relative paths returned by the scan. Folders come
 * first, then files, each group sorted by name (numeric-aware, so "doc2" precedes "doc10").
 */
function buildTree(files: ProjectFile[]): FolderNode {
  const root: FolderNode = {
    name: '',
    path: '',
    folders: [],
    files: [],
    count: 0,
    busy: false,
    failed: false,
  }
  const byPath = new Map<string, FolderNode>([['', root]])

  for (const f of files) {
    const parts = f.path.split('/')
    parts.pop() // the file name; what remains is its folder chain
    // Walk (and create) the chain of folders, updating the totals of every ancestor on the way.
    let node = root
    let acc = ''
    const chain: FolderNode[] = [root]
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part
      let child = byPath.get(acc)
      if (!child) {
        child = {
          name: part,
          path: acc,
          folders: [],
          files: [],
          count: 0,
          busy: false,
          failed: false,
        }
        byPath.set(acc, child)
        node.folders.push(child)
      }
      node = child
      chain.push(node)
    }
    node.files.push(f)
    for (const n of chain) {
      n.count += 1
      if (f.status === 'pending' || f.status === 'processing') n.busy = true
      if (f.status === 'failed') n.failed = true
    }
  }

  const cmp = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
  for (const n of byPath.values()) {
    n.folders.sort((x, y) => cmp(x.name, y.name))
    n.files.sort((x, y) => cmp(splitPath(x.path)[0], splitPath(y.path)[0]))
  }
  return root
}

/** Paths of every folder of the tree (used to open or close them all at once). */
function folderPaths(node: FolderNode, out: string[] = []): string[] {
  for (const c of node.folders) {
    out.push(c.path)
    folderPaths(c, out)
  }
  return out
}

/** Up to this many files the tree opens fully; a longer list starts collapsed so it stays scannable. */
const AUTO_OPEN_MAX_FILES = 25

/** Icon of a file row, with the colour of its type (same as the file cards of a chat). Status has its own marker. */
function FileIcon({ file }: { file: ProjectFile }) {
  const { icon: Icon, badgeClass, iconColor } = getFileMeta(file.path)
  return (
    <span className={cn('flex size-6 shrink-0 items-center justify-center rounded-md border', badgeClass)} aria-hidden>
      <Icon className={cn('size-3.5', iconColor)} />
    </span>
  )
}

/**
 * Marker beside the size of a file. The normal outcomes (text read directly / extracted) show nothing:
 * only a running extraction, a failure or a file the agent cannot read are worth the user's attention.
 * The full status is always available as the row tooltip.
 */
function FileStatus({ t, file }: { t: T; file: ProjectFile }) {
  if (file.status === 'pending' || file.status === 'processing') {
    return (
      <span className="flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        {t(`desktop.projects.doc_status.${file.status}`)}
      </span>
    )
  }
  if (file.status === 'failed') {
    return (
      <span className="flex min-w-0 items-center gap-1 text-xs text-amber-700 dark:text-amber-400">
        <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
        <span className="truncate">{t(`desktop.projects.doc_error.${file.error ?? 'failed'}`)}</span>
      </span>
    )
  }
  if (file.status === 'unsupported') {
    return <span className="shrink-0 text-xs text-muted-foreground">{t('desktop.projects.doc_status.unsupported')}</span>
  }
  return null
}

/** Left padding of a row at `depth`, so nesting reads as a tree without drawing guide lines. */
const indent = (depth: number) => ({ paddingLeft: 8 + depth * 18 })

/** One level of the tree: its sub-folders (collapsible) then its files. Recursive. */
function TreeLevel({
  t,
  node,
  depth,
  open,
  toggle,
  reveal,
  onOpenFile,
}: {
  t: T
  node: FolderNode
  depth: number
  open: Set<string>
  toggle: (path: string) => void
  reveal: (path: string) => void
  onOpenFile?: (path: string) => void
}) {
  // Files are buttons only where a click can open them (a chat); on the project page there is no preview.
  const Row = onOpenFile ? 'button' : 'div'
  return (
    <ul>
      {node.folders.map((folder) => {
        const isOpen = open.has(folder.path)
        return (
          <li key={folder.path}>
            <div className="group flex items-center rounded-lg pr-1 hover:bg-muted/50 dark:hover:bg-zinc-800/40">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggle(folder.path)}
                style={indent(depth)}
                className="focus-ring flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left"
              >
                <ChevronRight
                  className={cn('h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150', isOpen && 'rotate-90')}
                  aria-hidden
                />
                {isOpen ? (
                  <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                ) : (
                  <Folder className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                )}
                <span className="truncate text-[13px] font-medium text-foreground" title={folder.path}>
                  {folder.name}
                </span>
                {/* A collapsed folder still surfaces work in progress or failures inside it. */}
                {!isOpen && folder.failed ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
                ) : null}
                {!isOpen && !folder.failed && folder.busy ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
                ) : null}
                <span className="ml-auto shrink-0 pl-2 text-xs tabular-nums text-muted-foreground">{folder.count}</span>
              </button>
              <button
                type="button"
                className={cn(iconBtn, 'h-7 w-7 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100')}
                title={t('desktop.projects.reveal_file')}
                aria-label={`${t('desktop.projects.reveal_file')}: ${folder.name}`}
                onClick={() => reveal(folder.path)}
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
            {isOpen ? <TreeLevel t={t} node={folder} depth={depth + 1} open={open} toggle={toggle} reveal={reveal} onOpenFile={onOpenFile} /> : null}
          </li>
        )
      })}
      {node.files.map((f) => {
        const [name] = splitPath(f.path)
        const status =
          f.status === 'failed' ? t(`desktop.projects.doc_error.${f.error ?? 'failed'}`) : t(`desktop.projects.doc_status.${f.status}`)
        return (
          <li key={f.path}>
            <div
              className="group flex items-center rounded-lg pr-1 hover:bg-muted/50 dark:hover:bg-zinc-800/40"
              title={`${f.path} · ${formatSize(f.size)} · ${status}`}
            >
              {/* Files sit one chevron-width deeper than their folder name, so names line up. */}
              <Row
                {...(onOpenFile ? { type: 'button' as const, onClick: () => onOpenFile(f.path) } : {})}
                style={indent(depth)}
                className={cn('flex min-w-0 flex-1 items-center gap-2 rounded-lg py-1.5 pr-2 text-left', onOpenFile && 'focus-ring cursor-pointer')}
              >
                <span className="w-3.5 shrink-0" aria-hidden />
                <FileIcon file={f} />
                {/* Size and status go under the name: beside it they would leave no room for it in a narrow panel. */}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] text-foreground">{name}</span>
                  <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                    <span className="shrink-0 tabular-nums">{formatSize(f.size)}</span>
                    <FileStatus t={t} file={f} />
                  </span>
                </span>
              </Row>
              <button
                type="button"
                className={cn(iconBtn, 'h-7 w-7 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus-visible:opacity-100')}
                title={t('desktop.projects.reveal_file')}
                aria-label={`${t('desktop.projects.reveal_file')}: ${name}`}
                onClick={() => reveal(f.path)}
              >
                <FolderOpen className="h-3.5 w-3.5" aria-hidden />
              </button>
            </div>
          </li>
        )
      })}
    </ul>
  )
}

/**
 * The tab content for `project`.
 * @param onOpenFile opens a file by its path in the project folder; without it the rows are not clickable
 * @param refreshKey when it changes the folder is read again (the chat dock passes the end of a turn)
 */
export function DocumentsSection({ project, onOpenFile, refreshKey }: { project: Project; onOpenFile?: (path: string) => void; refreshKey?: unknown }) {
  const t = useT()
  const { projects } = useData()
  const [scan, setScan] = useState<ProjectScan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [uploading, setUploading] = useState<string | null>(null)
  const [uploadErrors, setUploadErrors] = useState<string[]>([])
  const [dragOver, setDragOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const slug = project.slug
  // Folders currently expanded (by relative path), and whether the initial open/closed choice was made.
  const [open, setOpen] = useState<Set<string>>(new Set())
  const initialised = useRef(false)

  const load = useCallback(async () => {
    try {
      setScan(await projects.scan(slug))
      setError(null)
    } catch (err) {
      setError(projectErrorText(err, t))
    }
  }, [projects, slug, t])

  // Scan when the tab opens, when the project is relinked to another folder and when the caller asks.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- scan on mount / folder change
    void load()
  }, [load, project.root_path, refreshKey])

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

  const files = useMemo(() => scan?.files ?? [], [scan])
  const tree = useMemo(() => buildTree(files), [files])

  // First scan only: a short list opens fully, a long one starts collapsed. Later scans (refresh,
  // extraction polling) never touch what the user opened or closed.
  useEffect(() => {
    if (initialised.current || scan === null) return
    initialised.current = true
    if (scan.files.length <= AUTO_OPEN_MAX_FILES) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-off initial state derived from the first scan
      setOpen(new Set(folderPaths(buildTree(scan.files))))
    }
  }, [scan])

  const toggle = (path: string) =>
    setOpen((prev) => {
      const next = new Set(prev)
      if (!next.delete(path)) next.add(path)
      return next
    })
  const hasFolders = tree.folders.length > 0
  const allOpen = hasFolders && folderPaths(tree).every((p) => open.has(p))

  return (
    // The whole section is the drop target for files; `relative` anchors the drop overlay.
    <section className="relative" {...dropProps}>
      <PanelHeading title={t('desktop.projects.project_files')} count={scan ? files.length : undefined}>
        <button type="button" className={panelActionCls} title={t('desktop.projects.refresh')} aria-label={t('desktop.projects.refresh')} onClick={() => void load()}>
          <RefreshCw className="size-4" aria-hidden />
        </button>
        {!project.missing ? (
          <button type="button" className={panelActionCls} title={t('desktop.projects.open_folder')} aria-label={t('desktop.projects.open_folder')} onClick={() => reveal()}>
            <FolderOpen className="size-4" aria-hidden />
          </button>
        ) : null}
      </PanelHeading>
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

      {/* Drop zone above the list: click to pick, or drop files anywhere on the section. Doubles as the upload progress line. */}
      {!project.missing ? (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={uploading !== null}
          className={cn(
            'focus-ring mt-3 flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-3 text-xs transition',
            dragOver
              ? 'border-primary/60 bg-primary/5 text-foreground'
              : 'border-border text-muted-foreground hover:bg-muted/40 hover:text-foreground dark:border-white/15',
          )}
        >
          {uploading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Upload className="h-3.5 w-3.5" aria-hidden />}
          <span className="truncate">{uploading ? t('projects_ws.docs_uploading', { name: uploading }) : t('projects_ws.docs_drop')}</span>
        </button>
      ) : null}

      {error ? (
        <p className="mt-3 text-xs text-destructive">{error}</p>
      ) : scan === null ? (
        <p className="mt-3 text-xs text-muted-foreground">{t('projects_ws.loading')}</p>
      ) : files.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">{t('desktop.projects.docs_empty')}</p>
      ) : (
        <div className="mt-3 rounded-xl border border-border/50 bg-card/40 p-1.5 dark:border-white/10 dark:bg-zinc-900/40">
          {/* Expand / collapse everything, only useful when there are folders to open. */}
          {hasFolders ? (
            <div className="flex justify-end pb-1">
              <button
                type="button"
                className="focus-ring cursor-pointer rounded-md px-1.5 py-0.5 text-xs text-muted-foreground transition hover:text-foreground"
                onClick={() => setOpen(allOpen ? new Set() : new Set(folderPaths(tree)))}
              >
                {t(allOpen ? 'desktop.projects.docs_collapse_all' : 'desktop.projects.docs_expand_all')}
              </button>
            </div>
          ) : null}
          <TreeLevel t={t} node={tree} depth={0} open={open} toggle={toggle} reveal={reveal} onOpenFile={onOpenFile} />
        </div>
      )}

      {scan?.truncated ? (
        <p className="mt-3 text-xs text-muted-foreground">{t('desktop.projects.docs_truncated', { count: files.length })}</p>
      ) : null}

      {uploadErrors.length > 0 ? (
        <div className="mt-3 space-y-1">
          {uploadErrors.map((e, i) => (
            <p key={i} className="text-xs text-destructive">
              {e}
            </p>
          ))}
        </div>
      ) : null}

      {/* Shown only while files are dragged over the section. */}
      {dragOver ? (
        <div className="pointer-events-none absolute inset-2 z-10 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary/60 bg-background/80 text-sm font-medium text-foreground">
          {t('desktop.projects.docs_drop_overlay')}
        </div>
      ) : null}
    </section>
  )
}
