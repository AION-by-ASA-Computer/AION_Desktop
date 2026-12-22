/**
 * The message composer: auto-growing textarea, "+" options menu, attachments, model chip, agent
 * (profile) selector, context gauge and send/stop button.
 *
 * Role: desktop counterpart of the vendor `renderComposer` (same container classes, single-line
 * pill that grows into a multi-line box, Enter sends / Shift+Enter newline). Differences, all
 * because of what pi offers: attachments are images only (base64 in the prompt), the model is
 * picked with the ported `ModelSelectChip` (the web "+" menu submenu is replaced by the chip because
 * on the desktop the model is the main per-turn choice). The "+" menu's mode entry offers Normale / Piano (Plan
 * Mode, run by the `aion-plan` pi extension; the choice is `settings.agentMode`); there is no web-restrict /
 * PII / voice control. The agent menu is always there, as in the web chat. The desktop's own permission
 * choice (`PermissionModeChoices`, because here the agent works on the user's computer) is an entry of the "+" menu. Attaching a folder
 * from the "+" menu points the agent at the original (no copy) and is what enables it: it shows as a chip
 * that stays for the whole chat until the user detaches it. Attaching a file still copies it into the chat.
 * In a narrow chat pane (sidebar + dock open) the one-line pill has no room for the text, so the
 * multi-line layout (text above, controls below) is used even for an empty draft.
 * The component owns the draft text; everything else is controlled by `ChatView`.
 * Used by: `ChatView`.
 */
import { Brain, Check, ChevronRight, Folder, ListChecks, MessageSquare, Paperclip, Plus, Send, Sparkles, Square, Wrench, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import { CircularUploadProgress } from '@/chat/components/CircularUploadProgress'
import { ContextBudgetBar, ContextBudgetGauge } from '@/chat/components/ContextBudgetBar'
import { groupByWhere } from '@/chat/lib/model-groups'
import { visibleText } from '@/chat/lib/visible-text'
import { PERMISSION_MODE_ICON, PermissionModeChoices } from '@/chat/components/PermissionModeMenu'
import { ProfileSelectorDropdown } from '@/chat/components/ProfileSelectorDropdown'
import type { ToolsViewMode } from '@/chat/components/WebResearchViews'
import type { ComposerAttachments } from '@/chat/useComposerAttachments'
import type { ComposerSettings, ReasoningEffort } from '@/chat/lib/composer-settings'
import type { ChatAgent } from '@/chat/useChatAgent'
import type { ChatPermissionsState } from '@/chat/useChatPermissions'
import type { ModelOption } from '@/domain/entities'
import type { ContextBudgetState } from '@/domain/sse/types'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { useAutoResizeTextarea } from '@/lib/hooks/use-auto-resize-textarea'

type Props = {
  streaming: boolean
  settings: ComposerSettings
  onSettingsChange: (patch: Partial<ComposerSettings>) => void
  models: ModelOption[]
  modelsLoading: boolean
  /** Slug of the local model being started right now (shows a spinner in the picker), or null. */
  startingModelSlug: string | null
  /** Error of the last local-model start, shown in the picker. */
  modelError: string | null
  /** Prepare a model for use (starts a stopped local one); resolves the slug to store, or null on failure. */
  onChooseModel: (option: ModelOption) => Promise<string | null>
  /** Agents, the one of this chat and the actions to change it (see `useChatAgent`). */
  agent: ChatAgent
  /** What the agent may do in this chat without asking (see `useChatPermissions`). */
  permissions: ChatPermissionsState
  /** Context usage of the last turn (null before the first one). */
  contextBudget: ContextBudgetState | null
  attachments: ComposerAttachments
  /** Send the text (with the ready attachments, read from `attachments.forTurn()` by the parent). */
  onSend: (text: string) => void
  onStop: () => void
  /** Hides the "AION can make mistakes" footer under the box (default: shown). */
  hideFooterHint?: boolean
  /**
   * Minimum height of the text area in lines (default 1 = the single-line pill that grows with the text).
   * Above 1 the composer always uses the tall box layout, e.g. the project page's starter composer.
   */
  minLines?: number
}

/** One entry of the "+" menu that opens a submenu on hover/click. */
function MenuEntry({
  icon,
  label,
  open,
  onToggle,
  wide = false,
  lowered = false,
  children,
}: {
  icon: ReactNode
  label: string
  open: boolean
  onToggle: () => void
  /** Wider submenu, for rows with a long description (fewer wrapped lines, so a shorter panel). */
  wide?: boolean
  /**
   * Submenu that hangs lower than its entry (its bottom edge goes below the entry's), for a tall panel:
   * submenus open upwards, so a tall one near the middle of the menu would run into the window's top edge.
   */
  lowered?: boolean
  children: ReactNode
}) {
  return (
    <div className="relative">
      <button
        type="button"
        onClick={onToggle}
        className={cn(
          'flex w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-colors text-left',
          open
            ? 'bg-primary/10 text-foreground dark:bg-white/10'
            : 'text-muted-foreground hover:bg-primary/10 hover:text-foreground dark:hover:bg-white/10',
        )}
      >
        {/* min-w-0 lets a long label truncate instead of pushing the chevron out of the row. */}
        <div className="flex min-w-0 items-center gap-2.5">
          {icon}
          <span className="truncate">{label}</span>
        </div>
        <ChevronRight size={13} className="shrink-0 opacity-60" aria-hidden />
      </button>
      {open ? (
        <div
          className={cn(
            'absolute bottom-full left-0 z-50 pb-1.5 sm:left-full sm:pb-0 sm:pl-1.5',
            wide ? 'w-72' : 'w-56',
            lowered ? 'sm:-bottom-[6.5rem]' : 'sm:bottom-0',
          )}
        >
          <div className="w-full rounded-2xl border border-border bg-card p-1.5 shadow-2xl animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-2 duration-200 sm:slide-in-from-left-2">
            {children}
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** A selectable row inside a submenu. */
function Choice({
  selected,
  label,
  description,
  disabled,
  status,
  onClick,
}: {
  selected: boolean
  /** Optional state dot before the label: green = running, pulsing = starting, hollow = stopped. */
  status?: 'running' | 'starting' | 'stopped'
  label: string
  description?: string
  /** Greyed out and not clickable (e.g. a local model whose engine is not installed). */
  disabled?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={cn(
        'flex w-full items-center justify-between rounded-xl px-2.5 py-1.5 text-xs font-medium transition-colors text-left disabled:opacity-50 disabled:pointer-events-none',
        selected ? 'bg-primary/10 text-primary' : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
      )}
    >
      <div className="flex items-start gap-2">
        {status ? (
          <span
            aria-hidden
            className={cn(
              'mt-1 size-2 shrink-0 rounded-full',
              status === 'running' && 'bg-emerald-500',
              status === 'starting' && 'animate-pulse bg-amber-500',
              status === 'stopped' && 'border border-muted-foreground/50',
            )}
          />
        ) : null}
      <div className="flex flex-col">
        <span>{label}</span>
        {description ? <span className="text-[0.68rem] text-muted-foreground/75 font-normal">{description}</span> : null}
      </div>
      </div>
      {selected ? <Check size={12} className="shrink-0 text-primary ml-2" /> : null}
    </button>
  )
}

/** Last component of a folder path (either separator), shown on the chip; the full path is in its tooltip. */
function folderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean)
  return visibleText(parts[parts.length - 1] ?? path)
}

/**
 * File picker filter: images pi takes inline plus the text/code types the agent reads from the
 * chat folder. The authoritative check is `partitionAttachable` (pickers and drops differ).
 */
const ACCEPT_ATTR = [
  'image/png,image/jpeg,image/gif,image/webp',
  'text/*,application/json',
  '.md,.markdown,.csv,.tsv,.log,.yaml,.yml,.toml,.xml,.sql,.sh,.js,.jsx,.ts,.tsx,.py,.rs,.go,.java,.c,.h,.cpp,.cs,.rb,.php',
].join(',')

const TOOLS_VIEW_LABELS: { mode: ToolsViewMode; label: string; desc?: string }[] = [
  { mode: 'compact', label: 'chat.tools.compact', desc: 'chat.tools.compact_desc' },
  { mode: 'partial', label: 'chat.tools.partial' },
  { mode: 'full', label: 'chat.tools.full' },
  { mode: 'hidden', label: 'chat.tools.hide' },
]

/** Line height of the textarea (`leading-[24px]`), used to size `minLines`. */
const LINE_HEIGHT_PX = 24

/**
 * Composer width (px) under which the one-line pill is dropped: "+", agent pill and send button take
 * about 300px, and the placeholder needs about 240px more to be readable.
 */
const NARROW_COMPOSER_PX = 540

/**
 * Composer width (px) under which the agent pill keeps only its icon: below it the name would be cut to a
 * few letters. The plan chip and the context gauge share the same row, so each raises the threshold.
 */
const ICON_ONLY_AGENT_PX = 260
const PLAN_CHIP_PX = 90
const CONTEXT_GAUGE_PX = 45

/** Composer bar. */
export function Composer({
  streaming,
  settings,
  onSettingsChange,
  models,
  modelsLoading,
  startingModelSlug,
  modelError,
  onChooseModel,
  agent,
  permissions,
  contextBudget,
  attachments,
  onSend,
  onStop,
  hideFooterHint = false,
  minLines = 1,
}: Props) {
  const t = useT()
  const [input, setInput] = useState('')
  const [autoMultiLine, setIsMultiLine] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  /** Measured width of the composer; 0 until the first measure. */
  const [width, setWidth] = useState(0)
  const isNarrow = width > 0 && width < NARROW_COMPOSER_PX
  // A narrow pane or a minimum of several lines forces the tall layout even for an empty draft.
  const isMultiLine = autoMultiLine || isNarrow || minLines > 1
  const [plusOpen, setPlusOpen] = useState(false)
  const [subMenu, setSubMenu] = useState<'tools' | 'thinking' | 'model' | 'permissions' | 'mode' | null>(null)
  const [budgetOpen, setBudgetOpen] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const plusRef = useRef<HTMLDivElement>(null)

  useAutoResizeTextarea(textareaRef, input, { minHeight: Math.max(28, minLines * LINE_HEIGHT_PX + 8), maxHeight: 220, onMultiLineChange: setIsMultiLine })

  // Follow the composer's own width, not the window's: the sidebar and the dock narrow the pane too.
  // The root is measured because its width does not depend on the layout chosen (no feedback loop).
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      // 0 means not laid out (hidden): keep the current layout.
      if (el.clientWidth > 0) setWidth(el.clientWidth)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // Close the "+" menu when clicking elsewhere.
  useEffect(() => {
    if (!plusOpen) return
    const onDoc = (e: MouseEvent) => {
      if (plusRef.current && !plusRef.current.contains(e.target as Node)) {
        setPlusOpen(false)
        setSubMenu(null)
      }
    }
    window.addEventListener('mousedown', onDoc)
    return () => window.removeEventListener('mousedown', onDoc)
  }, [plusOpen])

  // Back in the textarea once a turn ends, so the user can type the next message at once.
  useEffect(() => {
    if (!streaming) textareaRef.current?.focus()
  }, [streaming])

  const canSend = input.trim().length > 0 && !attachments.blocked && !streaming
  const submit = useCallback(() => {
    if (!canSend) return
    onSend(input)
    setInput('')
  }, [canSend, input, onSend])

  const closeMenus = () => {
    setPlusOpen(false)
    setSubMenu(null)
  }
  const setEffort = (effort: ReasoningEffort) => onSettingsChange({ thinkingEnabled: true, effort })

  /**
   * Apply a picked model; a stopped local model is started first and may take a while.
   * Resolves to false when the model could not be started: the caller then keeps the menu open so the
   * error (`modelError`, rendered inside the model submenu) stays visible instead of vanishing with it.
   */
  const selectModel = async (slug: string | null): Promise<boolean> => {
    const option = slug ? models.find((m) => m.slug === slug) : undefined
    if (!option) {
      onSettingsChange({ model: slug })
      return true
    }
    const resolved = await onChooseModel(option)
    if (!resolved) return false
    onSettingsChange({ model: resolved })
    return true
  }
  const { local: localModels, cloud: cloudModels } = groupByWhere(models)
  /** Rows of one group inside the "+" menu's model submenu. */
  const modelRows = (list: ModelOption[]) =>
    list.map((m) => (
      <Choice
        key={m.slug}
        selected={m.slug === settings.model}
        label={m.display_name}
        status={
          startingModelSlug === m.slug ? 'starting' : m.kind === 'local' ? (m.running ? 'running' : 'stopped') : undefined
        }
        description={
          m.unavailableReason
            ? t(`chat.model.unavailable_${m.unavailableReason}`)
            : m.localStart && !m.running
              ? t('chat.model.start_hint')
              : m.kind === 'local'
                ? t('chat.model.running_hint')
                : m.description
        }
        disabled={!m.enabled || startingModelSlug !== null}
        onClick={() => {
          // Close only on success; on failure the error is shown in this still-open submenu.
          void selectModel(m.slug).then((ok) => {
            if (ok) closeMenus()
          })
        }}
      />
    ))
  /** Icon of the chat's current permission mode (the default one until the permissions are read). */
  const PermissionIcon = PERMISSION_MODE_ICON[permissions.permissions?.mode ?? 'ask']
  /** Plan Mode is on: a removable orange chip next to the "+" says so while the menu is closed. */
  const planActive = settings.agentMode === 'plan'
  /** Chip shown only in Plan Mode: names the mode and exits it with one click (back to Normal). */
  const planChip = planActive ? (
    <button
      type="button"
      onClick={() => onSettingsChange({ agentMode: 'normal' })}
      title={t('chat.agent_mode.exit_plan')}
      aria-label={t('chat.agent_mode.exit_plan')}
      className="focus-ring group inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border border-plan/40 bg-plan/12 pl-3 pr-2 text-xs font-semibold text-plan transition-colors hover:bg-plan/20 sm:h-9.5"
    >
      <ListChecks size={14} aria-hidden />
      {t('chat.agent_mode.plan')}
      <X size={13} className="opacity-60 transition-opacity group-hover:opacity-100" aria-hidden />
    </button>
  ) : null
  const plusMenu = (
    <div ref={plusRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          setPlusOpen((p) => !p)
          setSubMenu(null)
        }}
        className={cn(
          'focus-ring relative inline-flex size-9 sm:size-9.5 items-center justify-center rounded-full border shadow-2xs backdrop-blur-md transition-all duration-200 active:scale-95',
          // Full access is the one mode that must stay visible while the menu is closed.
          permissions.permissions?.mode === 'full'
            ? 'border-amber-500/50 bg-amber-500/15 text-amber-800 hover:bg-amber-500/25 dark:text-amber-300'
            : plusOpen || settings.thinkingEnabled
            ? 'border-primary/40 bg-primary/10 text-primary shadow-xs'
            : 'border-black/[0.08] bg-muted/40 text-muted-foreground hover:bg-muted/70 hover:text-foreground dark:border-white/[0.12] dark:bg-card/80 dark:hover:bg-card/95',
        )}
        title={t('chat.tools.plus_tooltip')}
        aria-label={t('chat.tools.plus_tooltip')}
      >
        <Plus size={16} className={cn('transition-transform duration-200', plusOpen && 'rotate-45')} aria-hidden />
      </button>
      {plusOpen ? (
        <div className="absolute bottom-full left-0 z-50 mb-2 w-56 rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-2xl ring-1 ring-border/50 animate-in fade-in-0 zoom-in-95 slide-in-from-bottom-2 duration-200">
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors text-left"
            onClick={() => {
              fileInputRef.current?.click()
              closeMenus()
            }}
          >
            <Paperclip size={14} className="shrink-0 opacity-80" aria-hidden />
            <span>{t('chat.upload.button')}</span>
          </button>
          {/* The shell opens the system dialog: the WebView never sees or sends a path. */}
          <button
            type="button"
            className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium text-muted-foreground hover:bg-primary/10 hover:text-primary transition-colors text-left"
            onClick={() => {
              permissions.attachFolder()
              closeMenus()
            }}
          >
            <Folder size={14} className="shrink-0 opacity-80" aria-hidden />
            <span>{t('desktop.permissions.attachFolder')}</span>
          </button>
          <div className="my-1 border-t border-border/45" />
          {/* Agent mode (Normale / Piano): the choice lives here, not in a pill in the composer. Only the plan
              state machine (dock) sets it back to Normale. */}
          <MenuEntry
            icon={
              planActive ? (
                <ListChecks size={14} className="shrink-0 text-plan" aria-hidden />
              ) : (
                <MessageSquare size={14} className="shrink-0 opacity-80" aria-hidden />
              )
            }
            label={`${t('chat.agent_mode.label')}: ${t(planActive ? 'chat.agent_mode.plan' : 'chat.agent_mode.normal')}`}
            wide
            open={subMenu === 'mode'}
            onToggle={() => setSubMenu((s) => (s === 'mode' ? null : 'mode'))}
          >
            <div className="px-2.5 py-1 text-[0.714em] font-semibold text-muted-foreground border-b border-border/45 mb-1">
              {t('chat.agent_mode.select')}
            </div>
            <div className="space-y-0.5">
              {(
                [
                  ['normal', 'chat.agent_mode.normal', 'chat.agent_mode.normal_desc'],
                  ['plan', 'chat.agent_mode.plan', 'chat.agent_mode.plan_desc'],
                ] as const
              ).map(([agentMode, label, desc]) => (
                <Choice
                  key={agentMode}
                  selected={(planActive ? 'plan' : 'normal') === agentMode}
                  label={t(label)}
                  description={t(desc)}
                  onClick={() => {
                    onSettingsChange({ agentMode })
                    closeMenus()
                  }}
                />
              ))}
            </div>
          </MenuEntry>
          {/* Also shown while the list is still loading, so the entry does not pop in later. */}
          {models.length > 0 || modelsLoading ? (
            <MenuEntry
              icon={<Sparkles size={14} className="shrink-0 opacity-80" aria-hidden />}
              label={t('chat.model.label')}
              open={subMenu === 'model'}
              onToggle={() => setSubMenu((s) => (s === 'model' ? null : 'model'))}
            >
              <div className="max-h-72 space-y-0.5 overflow-y-auto custom-scrollbar">
                {models.length === 0 ? (
                  <p className="px-2.5 py-1 text-[0.68rem] text-muted-foreground">{t('desktop.models.loading')}</p>
                ) : null}
                {localModels.length > 0 ? (
                  <>
                    <div className="px-2.5 py-1 text-[0.714em] font-semibold text-muted-foreground">{t('chat.model.group_local')}</div>
                    {modelRows(localModels)}
                  </>
                ) : null}
                {cloudModels.length > 0 ? (
                  <>
                    <div className="px-2.5 py-1 text-[0.714em] font-semibold text-muted-foreground">{t('chat.model.group_cloud')}</div>
                    {modelRows(cloudModels)}
                  </>
                ) : null}
                {modelError ? <p role="alert" className="px-2.5 py-1 text-[0.68rem] text-destructive">{modelError}</p> : null}
              </div>
            </MenuEntry>
          ) : null}
          {/* Hidden until the shell has reported the chat's permissions. */}
          {permissions.permissions ? (
            <MenuEntry
              icon={<PermissionIcon size={14} className="shrink-0 opacity-80" aria-hidden />}
              label={`${t('desktop.permissions.label')}: ${t(`desktop.permissions.modes.${permissions.permissions.mode}.short`)}`}
              wide
              lowered
              open={subMenu === 'permissions'}
              onToggle={() => {
                // Read again on open: the mode may have changed elsewhere (a branch, another window).
                if (subMenu !== 'permissions') permissions.refresh()
                setSubMenu((s) => (s === 'permissions' ? null : 'permissions'))
              }}
            >
              <PermissionModeChoices state={permissions} onDone={closeMenus} />
            </MenuEntry>
          ) : null}
          <MenuEntry
            icon={<Brain size={14} className="shrink-0 opacity-80" aria-hidden />}
            label={t('chat.thinking.label')}
            open={subMenu === 'thinking'}
            onToggle={() => setSubMenu((s) => (s === 'thinking' ? null : 'thinking'))}
          >
            <div className="px-2.5 py-1 text-[0.714em] font-semibold text-muted-foreground border-b border-border/45 mb-1">
              {t('chat.thinking.select')}
            </div>
            <div className="space-y-0.5">
              <Choice
                selected={!settings.thinkingEnabled}
                label={t('chat.thinking.disable')}
                description={t('chat.thinking.disable_desc')}
                onClick={() => {
                  onSettingsChange({ thinkingEnabled: false })
                  closeMenus()
                }}
              />
              {(
                [
                  ['min', 'chat.thinking.min', 'chat.thinking.min_desc'],
                  ['medium', 'chat.thinking.med', 'chat.thinking.med_desc'],
                  ['max', 'chat.thinking.max', 'chat.thinking.max_desc'],
                ] as const
              ).map(([effort, label, desc]) => (
                <Choice
                  key={effort}
                  selected={settings.thinkingEnabled && settings.effort === effort}
                  label={t(label)}
                  description={t(desc)}
                  onClick={() => {
                    setEffort(effort)
                    closeMenus()
                  }}
                />
              ))}
            </div>
          </MenuEntry>
          <MenuEntry
            icon={<Wrench size={14} className="shrink-0 opacity-80" aria-hidden />}
            label={t('chat.tools.view_label')}
            open={subMenu === 'tools'}
            onToggle={() => setSubMenu((s) => (s === 'tools' ? null : 'tools'))}
          >
            <div className="px-2.5 py-1 text-[0.714em] font-semibold text-muted-foreground border-b border-border/45 mb-1">
              {t('chat.tools.select_view')}
            </div>
            <div className="space-y-0.5">
              {TOOLS_VIEW_LABELS.map(({ mode, label, desc }) => (
                <Choice
                  key={mode}
                  selected={settings.toolsView === mode}
                  label={t(label)}
                  description={desc ? t(desc) : undefined}
                  onClick={() => {
                    onSettingsChange({ toolsView: mode })
                    closeMenus()
                  }}
                />
              ))}
            </div>
          </MenuEntry>
        </div>
      ) : null}
    </div>
  )

  const iconOnlyAgent =
    width > 0 && width < ICON_ONLY_AGENT_PX + (planActive ? PLAN_CHIP_PX : 0) + (contextBudget ? CONTEXT_GAUGE_PX : 0)

  // Absent only until the agents are loaded (or when that failed, which `agent.error` reports below).
  const profileSelector = agent.active ? (
    <ProfileSelectorDropdown
      agents={agent.agents}
      value={agent.active.slug}
      defaultSlug={agent.defaultSlug}
      onChange={agent.choose}
      onSetDefault={agent.setDefault}
      iconOnly={iconOnlyAgent}
    />
  ) : null

  const sendButton = (
    <div className="flex shrink-0 items-center gap-1.5">
      {contextBudget ? (
        <ContextBudgetGauge
          pct={contextBudget.pct}
          triggerPct={
            contextBudget.maxPrompt > 0 ? Math.min(100, (contextBudget.trigger / contextBudget.maxPrompt) * 100) : 92
          }
          active={budgetOpen}
          onClick={() => setBudgetOpen((o) => !o)}
        />
      ) : null}
      {streaming ? (
        <button
          type="button"
          onClick={onStop}
          aria-label="Stop"
          className="focus-ring inline-flex size-9 sm:size-9.5 items-center justify-center rounded-full bg-destructive/20 text-destructive transition-all duration-200 hover:scale-105 hover:bg-destructive/30 active:scale-95 cursor-pointer"
        >
          <Square size={13} aria-hidden fill="currentColor" />
        </button>
      ) : (
        <button
          type="submit"
          disabled={!canSend}
          onClick={(e) => {
            e.preventDefault()
            submit()
          }}
          title={attachments.blocked ? t('chat.upload.send_blocked') : undefined}
          aria-label="Send"
          className={cn(
            'focus-ring inline-flex size-9 sm:size-9.5 items-center justify-center rounded-full transition-all duration-300 ease-out',
            canSend
              ? 'bg-primary text-primary-foreground shadow-md shadow-primary/25 hover:scale-105 hover:bg-primary/95 active:scale-95 cursor-pointer'
              : 'bg-muted text-muted-foreground/40 opacity-40 cursor-not-allowed pointer-events-none scale-95',
          )}
        >
          <Send size={15} aria-hidden className={input.trim() ? 'translate-x-px' : ''} />
        </button>
      )}
    </div>
  )

  const leftControls = (
    // `min-w-0`: the agent pill truncates rather than pushing the send button out of a narrow box.
    <div className="flex min-w-0 items-center gap-1.5">
      {plusMenu}
      {planChip}
      {profileSelector}
    </div>
  )

  return (
    <div ref={rootRef} className="w-full">
      {budgetOpen ? (
        contextBudget ? (
          <ContextBudgetBar budget={contextBudget} className="mb-3" />
        ) : (
          <div className="mb-3 rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5 text-[0.786em] text-muted-foreground">
            {t('chat.context_budget.unavailable')}
          </div>
        )
      ) : null}
      {agent.error ? (
        <p role="alert" className="mb-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          {agent.error}
        </p>
      ) : null}
      {permissions.error ? (
        <p role="alert" className="mb-3 rounded-xl border border-destructive/40 bg-destructive/10 px-4 py-2 text-xs text-destructive">
          {permissions.error}
        </p>
      ) : null}
      {attachments.items.length > 0 || permissions.folders.length > 0 ? (
        <div className="mb-3 flex flex-wrap gap-2" aria-live="polite">
          {/* Attached folders: pointed at, not uploaded, so no progress; they outlive each message. */}
          {permissions.folders.map((folder) => {
            const name = folderName(folder.path)
            return (
              <span
                key={folder.id}
                className="inline-flex max-w-full items-center gap-2 rounded-full border border-border bg-muted/60 px-3 py-1.5 text-[0.857em] font-medium text-foreground backdrop-blur-sm"
                title={t('desktop.permissions.attachedFolder', { path: visibleText(folder.path) })}
              >
                <Folder size={14} className="shrink-0 text-muted-foreground" aria-hidden />
                <span className="truncate max-w-[14rem]">{name}</span>
                <button
                  type="button"
                  className="focus-ring rounded-full px-0.5 text-muted-foreground hover:text-destructive transition-colors"
                  aria-label={t('desktop.permissions.detachFolder', { name })}
                  onClick={() => permissions.detachFolder(folder.id)}
                >
                  ×
                </button>
              </span>
            )
          })}
          {attachments.items.map((item) => {
            const statusLabel =
              item.status === 'done'
                ? t('chat.upload.done')
                : item.status === 'error'
                  ? item.error === 'upload'
                    ? t('chat.attach.upload_failed')
                    : t('chat.upload.failed')
                  : t('chat.upload.uploading', { progress: item.progress })
            return (
              <span
                key={item.id}
                className={cn(
                  'inline-flex max-w-full items-center gap-2 rounded-full border px-3 py-1.5 text-[0.857em] font-medium backdrop-blur-sm',
                  item.status === 'error'
                    ? 'border-destructive/40 bg-destructive/10 text-destructive'
                    : 'border-border bg-muted/60 text-foreground',
                )}
                title={statusLabel}
              >
                <CircularUploadProgress
                  value={item.progress}
                  status={item.status === 'reading' ? 'uploading' : item.status}
                  size={18}
                />
                <span className="truncate max-w-[14rem]">{item.file.name}</span>
                {item.status === 'error' ? (
                  <button
                    type="button"
                    className="focus-ring rounded-full px-1 text-[0.786em] font-semibold hover:underline"
                    onClick={() => attachments.retry(item.id)}
                  >
                    {t('chat.upload.retry')}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="focus-ring rounded-full px-0.5 text-muted-foreground hover:text-destructive transition-colors"
                  aria-label={t('chat.remove_file', { name: item.file.name })}
                  onClick={() => attachments.remove(item.id)}
                >
                  ×
                </button>
              </span>
            )
          })}
        </div>
      ) : null}
      {attachments.rejected.unsupported > 0 ? (
        <p role="status" className="mb-3 text-xs text-muted-foreground">
          {t('chat.attach.unsupported')}
        </p>
      ) : null}
      {attachments.rejected.notReadable > 0 ? (
        <p role="status" className="mb-3 text-xs text-muted-foreground">
          {t('chat.attach.not_readable')}
        </p>
      ) : null}

      <div
        className={cn(
          'relative flex min-w-0 flex-col overflow-visible border shadow-lg backdrop-blur-xl transition-[border-radius,padding,border-color,background-color,box-shadow,gap] duration-200 ease-out',
          isMultiLine
            ? 'rounded-[24px] px-4 pt-3 pb-2.5 gap-2'
            : 'rounded-[30px] p-2 px-3.5 sm:px-4 min-h-[54px] sm:min-h-[56px] justify-center',
          'border-border/80 bg-card/85 hover:border-border focus-within:border-primary/60 focus-within:ring-2 focus-within:ring-primary/20 focus-within:shadow-[0_4px_28px_-4px_hsl(var(--primary)/0.2)] dark:border-border/90 dark:bg-card/90 dark:hover:border-border',
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPT_ATTR}
          className="hidden"
          onChange={(e) => {
            attachments.add(Array.from(e.target.files || []))
            e.target.value = ''
          }}
        />
        <div
          className={cn(
            'flex min-w-0 w-full transition-all duration-200 ease-out',
            isMultiLine ? 'flex-col gap-1.5' : 'flex-row items-center gap-2',
          )}
        >
          {!isMultiLine ? <div className="shrink-0 animate-in fade-in duration-150">{leftControls}</div> : null}
          <div className={cn('min-w-0 flex items-center', isMultiLine ? 'w-full' : 'flex-1')}>
            <textarea
              ref={textareaRef}
              value={input}
              disabled={streaming}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                // Enter sends, Shift+Enter inserts a newline (IME composition must not send).
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  submit()
                }
              }}
              placeholder={t('chat.composer_placeholder')}
              className={cn(
                'chat-font box-border w-full resize-none break-words border-0 bg-transparent text-[0.95rem] sm:text-[1.025rem] text-foreground [overflow-wrap:anywhere] placeholder:text-muted-foreground/60 outline-none focus:outline-none focus:ring-0 focus-visible:outline-none focus-visible:ring-0',
                isMultiLine
                  ? 'min-h-[34px] px-1 py-1 leading-[24px] overflow-y-auto custom-scrollbar'
                  : 'h-[32px] min-h-[32px] max-h-[32px] px-2 py-0.5 leading-[24px] overflow-hidden whitespace-nowrap',
              )}
              rows={1}
              style={minLines > 1 ? { minHeight: minLines * LINE_HEIGHT_PX + 8 } : undefined}
            />
          </div>
          {!isMultiLine ? <div className="shrink-0 animate-in fade-in duration-150">{sendButton}</div> : null}
          {isMultiLine ? (
            <div className="flex min-w-0 items-center justify-between gap-x-2 pt-1.5 border-t border-black/[0.04] dark:border-white/[0.04] animate-in fade-in duration-200">
              {leftControls}
              {sendButton}
            </div>
          ) : null}
        </div>
      </div>
      {hideFooterHint ? null : (
        <div className="mt-3 text-center text-[0.857em] font-medium text-muted-foreground">{t('chat.footer_hint')}</div>
      )}
    </div>
  )
}

