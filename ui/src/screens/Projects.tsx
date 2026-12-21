/**
 * "Progetti" screen entry point, mounted by `App` for `/projects` and `/projects/<slug>`.
 *
 * Role: thin router between the project list (`ProjectsPage`) and the page of one project
 * (`ProjectWorkspace`). The slug is URL-decoded here and used as `key`, so opening another project
 * remounts the workspace and no state (loaded project, composer text, panel tab) leaks between projects.
 * See docs/architettura.md, "Progetti".
 */
import { usePathname } from '@/router'
import ProjectsPage from './projects/ProjectsPage'
import ProjectWorkspace from './projects/ProjectWorkspace'

/** Slug from `/projects/<slug>`, or null for the list (and for a malformed escape). */
function slugFromPath(pathname: string): string | null {
  const rest = pathname.slice('/projects/'.length).split('/')[0]
  if (!pathname.startsWith('/projects/') || !rest) return null
  try {
    return decodeURIComponent(rest)
  } catch {
    return null
  }
}

export default function Projects() {
  const pathname = usePathname()
  const slug = slugFromPath(pathname)
  return slug ? <ProjectWorkspace key={slug} slug={slug} /> : <ProjectsPage />
}
