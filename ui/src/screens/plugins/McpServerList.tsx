/**
 * The "MCP servers" section of a plugin in the reader: what each server runs or calls, whether this app can
 * run it, and the actions to try it (check, sign in, sign out).
 *
 * Role: every server is shown with its exact command line or URL (the user must see what will run), which the
 * user can change unless the plugin ships with the app (`ServerLaunch.tsx`), the result of the last action (status and tools, as pi reports them) and, for remote servers, "Sign in" once a
 * check found that the server wants it and "Sign out" once connected. The actions go through `plugins.mcpAction`, which talks to the running pi process: a chat must
 * have been opened once, and an answer in progress blocks them (`mcp_busy`). Which agents use a server is
 * decided in the agent editor, not here. Used by: `PluginReader.tsx` (plugin view) and
 * `ConnectorSetup.tsx`.
 */
import { CircleAlert, Globe, Loader2, Terminal } from 'lucide-react'
import { useState } from 'react'

import type { McpAction } from '@/data/plugins'
import { useData } from '@/data/data-context'
import type { McpActionResult, McpServerInfo, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { programName } from './compatibility'
import { pluginErrorText, unsupportedReasonKey } from './plugin-form'
import { barBtn, ReaderSection } from './reader-parts'
import { LaunchText, ServerLaunch } from './ServerLaunch'

/** What the row remembers after an action: the answer, or why it failed. Both are tagged with the action. */
type Outcome = { result: McpActionResult } | { error: string }

/** One server row: header (icon, name, status), exact target, actions and the last outcome. */
function ServerRow({ plugin, server, connector, onChanged }: { plugin: PluginInfo; server: McpServerInfo; connector?: { ready: boolean; hideTarget: boolean }; onChanged?: () => void }) {
  const t = useT()
  const { plugins } = useData()
  const [running, setRunning] = useState<McpAction | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const supported = !server.unsupported
  const remote = server.transport === 'http'
  // A connector signs in above (`ConnectorSetup`), not through pi, and cannot be tried before that.
  const ownSignIn = remote && !connector
  const blocked = connector?.ready === false

  const run = async (action: McpAction) => {
    setRunning(action)
    setOutcome(null)
    try {
      setOutcome({ result: await plugins.mcpAction(action, plugin.id, server.name) })
    } catch (err) {
      setOutcome({ error: pluginErrorText(err, t) })
    } finally {
      setRunning(null)
    }
  }

  const result = outcome && 'result' in outcome ? outcome.result : null
  const Icon = remote ? Globe : Terminal
  return (
    <li className="px-5 py-4">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
        <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="text-[15px] font-semibold tracking-[-0.01em]">{server.name}</span>
        <span className="text-xs text-muted-foreground">
          {server.transport === 'stdio' ? t('desktop.plugins.mcpLocal') : remote ? t('desktop.plugins.mcpRemote') : t('desktop.plugins.mcpOther')}
        </span>
        {server.original !== undefined ? <span className="rounded-full bg-foreground/10 px-2 py-0.5 text-[11px] font-medium">{t('desktop.plugins.launch.customised')}</span> : null}
        {result ? (
          <span
            className={cn(
              'rounded-full px-2 py-0.5 text-[11px] font-medium',
              result.status === 'connected' ? 'bg-emerald-500/15 text-emerald-800 dark:text-emerald-300' : 'bg-amber-500/15 text-amber-800 dark:text-amber-200',
            )}
          >
            {t(`desktop.plugins.mcpStatus_${result.status}`)}
          </span>
        ) : null}
        {supported ? (
          <span className="ml-auto flex flex-wrap items-center gap-1.5">
            {running === 'login' ? (
              <button type="button" onClick={() => void plugins.mcpCancel()} className={barBtn}>
                {t('desktop.plugins.mcpCancel')}
              </button>
            ) : null}
            <button type="button" disabled={running !== null || blocked} title={blocked ? t('desktop.plugins.connector.errorSignIn') : undefined} onClick={() => void run('check')} className={barBtn}>
              {running === 'check' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              {t('desktop.plugins.mcpCheck')}
            </button>
            {/* Sign-in is offered only once a check found that the server wants it: many remote servers
                are public, and a sign-in forced on them fails (they have no OAuth to register with). */}
            {ownSignIn && (result?.status === 'needs_login' || running === 'login') ? (
              <button type="button" disabled={running !== null} onClick={() => void run('login')} className={barBtn}>
                {running === 'login' ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                {t('desktop.plugins.mcpLogin')}
              </button>
            ) : null}
            {ownSignIn && result?.status === 'connected' ? (
              <button type="button" disabled={running !== null} onClick={() => void run('logout')} className={barBtn}>
                {t('desktop.plugins.mcpLogout')}
              </button>
            ) : null}
          </span>
        ) : null}
      </div>
      {/* The exact command line or URL: what the user is trusting by switching the server on. */}
      {connector?.hideTarget ? null : plugin.origin === 'import' && supported && onChanged ? (
        <ServerLaunch
          pluginId={plugin.id}
          server={server}
          onChanged={() => {
            // The last check was about the old command.
            setOutcome(null)
            onChanged()
          }}
        />
      ) : (
        <div className="mt-3">
          <LaunchText text={server.target} />
        </div>
      )}
      {server.missing && !server.unsupported ? (
        // The program is not installed: say what to install instead of letting a check fail with "command not found".
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-200">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {t('desktop.plugins.mcpMissingProgram', { program: programName(server.missing), command: server.missing })}
        </p>
      ) : null}
      {server.unsupported ? (
        <p className="mt-1.5 flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-200">
          <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          {t('desktop.plugins.mcpUnsupported', { reason: t(unsupportedReasonKey(server.unsupported)) })}
        </p>
      ) : null}
      {running === 'login' ? <p className="mt-1.5 text-xs text-muted-foreground">{t('desktop.plugins.mcpSigningIn')}</p> : null}
      {outcome && 'error' in outcome ? (
        <p role="alert" className="mt-1.5 text-xs text-destructive">
          {outcome.error}
        </p>
      ) : null}
      {result ? (
        <div className="mt-1.5 space-y-1 text-xs text-muted-foreground">
          {result.message ? <p className="whitespace-pre-wrap break-words">{result.message}</p> : null}
          {result.tools.length > 0 ? (
            <>
              <p className="font-medium text-foreground">{t('desktop.plugins.mcpToolsCount', { count: result.tools.length })}</p>
              <ul className="space-y-0.5">
                {result.tools.map((tool) => (
                  <li key={tool.name} className="flex min-w-0 flex-wrap items-baseline gap-x-2">
                    <code className="font-mono text-[12px] text-foreground">{tool.name}</code>
                    <span className="rounded-full bg-muted px-1.5 text-[10.5px]">{tool.readOnly ? t('desktop.plugins.mcpToolReadOnly') : t('desktop.plugins.mcpToolAsks')}</span>
                    {tool.description ? <span className="min-w-0 truncate" title={tool.description}>{tool.description}</span> : null}
                  </li>
                ))}
              </ul>
              <p>{t('desktop.plugins.mcpToolsHint')}</p>
            </>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

/**
 * The section: heading, one line of explanation and the server rows. Renders nothing when there are none.
 * `connector`: set for a plugin the app signs in to by itself; `ready` once someone is signed in,
 * `hideTarget` when the command is already on the page, editable (the plugin only declares the default).
 * `onChanged` runs after the user changed the command of a server; without it commands are read-only.
 */
export function McpServerList({ plugin, connector, onChanged }: { plugin: PluginInfo; connector?: { ready: boolean; hideTarget: boolean }; onChanged?: () => void }) {
  const t = useT()
  if (plugin.mcpServers.length === 0) return null
  return (
    <ReaderSection title={t('desktop.plugins.mcpServers')} count={plugin.mcpServers.length} lead={t('desktop.plugins.mcpIntro')}>
      <ul className="pl-panel divide-y divide-border">
        {plugin.mcpServers.map((server) => (
          <ServerRow key={server.name} plugin={plugin} server={server} connector={connector} onChanged={onChanged} />
        ))}
      </ul>
    </ReaderSection>
  )
}
