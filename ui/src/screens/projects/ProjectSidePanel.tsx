/**
 * Side panel of the project workspace (`/projects/<slug>`): the "Documenti" tab (the files of the
 * project folder, {@link DocumentsSection}), the "Istruzioni" tab (`.aion/SOUL.md`, edited in
 * {@link SoulEditorDialog}) and the "Automazioni" tab ({@link AutomationsSection}).
 *
 * Ported from AION_Agents chat-ui (`components/projects/ProjectSidePanel.tsx`, commit c860fcd,
 * Apache-2.0); see docs/ui-port-manifest.md. Pruned: the memory and members tabs (out of
 * scope for the desktop: one local user, no project memory yet). The vendor panel lives in the shell
 * dock; here {@link ProjectWorkspace} renders it inline as an aside column, drawn with the
 * same frame as the dock of a chat ({@link SidePanel}).
 */
import { useEffect, useState } from 'react'
import { Clock, FolderKanban, Loader2, NotebookPen, PencilLine } from 'lucide-react'

import { PanelHeading } from '@/components/panel/PanelHeading'
import { SidePanel } from '@/components/panel/SidePanel'
import { useData } from '@/data/data-context'
import type { Project, ProjectInstructions } from '@/data/projects'
import { useT } from '@/i18n/use-t'
import { SkillMarkdown } from '@/screens/plugins/SkillMarkdown'
import { AutomationsSection } from './AutomationsSection'
import { DocumentsSection } from './DocumentsSection'
import { errorBannerCls, projectErrorText, secondaryBtn } from './project-ui'
import { SoulEditorDialog } from './SoulEditorDialog'

type PanelTab = 'docs' | 'instructions' | 'automations'

/**
 * The panel for `project`. `onClose` hides it (the workspace keeps the open/closed state);
 * `onInstructionsSaved` lets the workspace refresh the project (has_soul / excerpt) after a save.
 */
export function ProjectSidePanel({
  project,
  onClose,
  onInstructionsSaved,
}: {
  project: Project
  onClose: () => void
  onInstructionsSaved?: () => void
}) {
  const t = useT()
  const [tab, setTab] = useState<PanelTab>('docs')

  return (
    <aside aria-label={t('projects_ws.panel_label')} className="h-full min-h-0 w-full bg-card/40">
      <SidePanel
        label={t('projects_ws.panel_label')}
        tabs={[
          { id: 'docs', label: t('projects_ws.tab_docs'), icon: FolderKanban },
          { id: 'instructions', label: t('projects_ws.tab_instructions'), icon: NotebookPen },
          { id: 'automations', label: t('projects_ws.tab_automations'), icon: Clock },
        ]}
        active={tab}
        onSelect={setTab}
        onClose={onClose}
        closeLabel={t('dock.close')}
      >
        <div className="p-3">
          {tab === 'docs' ? (
            <DocumentsSection project={project} />
          ) : tab === 'automations' ? (
            // The posters read their colours from `ag-scope`.
            <div className="ag-scope">
              <AutomationsSection project={project} />
            </div>
          ) : (
            <InstructionsTab slug={project.slug} onSaved={onInstructionsSaved} />
          )}
        </div>
      </SidePanel>
    </aside>
  )
}

/**
 * The "Istruzioni" tab: reads `.aion/SOUL.md` through `projects.getInstructions`, renders it as safe
 * Markdown and opens the full editor. Reloads when the slug changes (another project opened).
 */
function InstructionsTab({ slug, onSaved }: { slug: string; onSaved?: () => void }) {
  const t = useT()
  const { projects } = useData()
  const [data, setData] = useState<ProjectInstructions | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    let cancelled = false
    // Fetch-on-mount: reset the previous project's text before loading this one.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setData(null)
    setError(null)
    projects
      .getInstructions(slug)
      .then((out) => {
        if (!cancelled) setData(out)
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(projectErrorText(err, t))
      })
    return () => {
      cancelled = true
    }
  }, [projects, slug, t])

  if (error) return <p className={errorBannerCls}>{error}</p>
  if (!data) {
    return (
      <p className="flex items-center gap-2 px-1 py-4 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        {t('projects_ws.loading')}
      </p>
    )
  }

  const text = data.content.trim()
  return (
    <div className="space-y-3">
      <PanelHeading title={t('projects_ws.instructions')}>
        <button type="button" className={secondaryBtn} onClick={() => setEditing(true)}>
          <PencilLine className="h-3.5 w-3.5" aria-hidden />
          {t('projects_ws.instructions_edit')}
        </button>
      </PanelHeading>
      {text ? (
        <div className="rounded-xl border border-border/70 bg-card/60 px-4 py-3 text-sm dark:border-white/10">
          <SkillMarkdown text={data.content} />
        </div>
      ) : (
        <p className="rounded-xl border border-dashed border-border/80 px-4 py-6 text-center text-xs leading-relaxed text-muted-foreground dark:border-white/10">
          {t('projects_ws.instructions_empty_owner')}
        </p>
      )}
      {editing ? (
        <SoulEditorDialog
          slug={slug}
          initial={data.content}
          maxChars={data.max_chars}
          onClose={() => setEditing(false)}
          onSaved={(content) => {
            setData({ ...data, content })
            onSaved?.()
          }}
        />
      ) : null}
    </div>
  )
}
