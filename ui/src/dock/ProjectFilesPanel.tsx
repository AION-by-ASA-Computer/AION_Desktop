/**
 * The "Progetto" tab of the dock, in project chats only: the files of the project folder.
 *
 * Role: the same list as the project page (`DocumentsSection`: folder tree, add files, show in the file manager), where a
 * click also opens the file in the dock's file tab. The files made by the chat itself are in the artifacts tab too.
 * Used by: `dock/DockShell.tsx`.
 */
import { AlertTriangle, Loader2 } from 'lucide-react'
import { useEffect, useState } from 'react'

import { useData } from '@/data/data-context'
import { PROJECTS_CHANGED_EVENT, type Project } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { DocumentsSection } from '@/screens/projects/DocumentsSection'
import { projectErrorText } from '@/screens/projects/project-ui'

type Props = {
  /** Project of the chat. */
  slug: string
  /** Opens a file; `path` is relative to the project folder. */
  onOpenFile: (path: string) => void
  /** Any value that changes when the folder may have new files (end of a turn): the list is read again. */
  refreshKey: unknown
}

/** The tab content. */
export function ProjectFilesPanel({ slug, onOpenFile, refreshKey }: Props) {
  const t = useT()
  const { projects } = useData()
  const [project, setProject] = useState<Project | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Load the project, and again when it changes elsewhere (its folder may have been relinked).
  useEffect(() => {
    let alive = true
    const load = () =>
      projects.get(slug).then(
        (p) => {
          if (!alive) return
          setProject(p)
          setError(null)
        },
        (err: unknown) => alive && setError(projectErrorText(err, t)),
      )
    void load()
    window.addEventListener(PROJECTS_CHANGED_EVENT, load)
    return () => {
      alive = false
      window.removeEventListener(PROJECTS_CHANGED_EVENT, load)
    }
  }, [projects, slug, t])

  if (error) {
    return (
      <p role="alert" className="flex items-start gap-2 p-4 text-xs text-destructive">
        <AlertTriangle className="size-4 shrink-0" aria-hidden />
        {error}
      </p>
    )
  }
  if (!project) {
    return (
      <p className="flex items-center gap-2 p-4 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" aria-hidden />
        {t('projects_ws.loading')}
      </p>
    )
  }
  return (
    <div className="p-3">
      <DocumentsSection project={project} onOpenFile={onOpenFile} refreshKey={refreshKey} />
    </div>
  )
}
