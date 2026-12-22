/**
 * Account and app of a connector (Gmail, Microsoft 365), at the top of its plugin page.
 *
 * Role: these plugins sign in with an OAuth app that the user's company creates once. The first section says who is
 * connected and offers sign-in or sign-out; the second holds the form and the guide to create the app, with the exact values to
 * paste in the provider's console, next to the always visible form for the resulting IDs. Then come the server's
 * command and permissions (`ConnectorAccess.tsx`) and the server itself. The sign-in itself runs in the shell (`src-tauri/src/connectors/`), which keeps tokens and secret in
 * the keychain: this screen only learns whether someone is signed in and with which address.
 * Used by: `PluginReader.tsx`.
 */
import { Check, ChevronRight, Copy, ExternalLink, Loader2, TriangleAlert, UserRound } from 'lucide-react'
import { isTauri } from '@tauri-apps/api/core'
import { useCallback, useEffect, useId, useState, type ReactNode } from 'react'

import { openExternalUrl } from '@/data/adapters/shell/ipc'
import { useData } from '@/data/data-context'
import { GMAIL_PLUGIN_ID } from '@/data/plugins'
import type { PluginConfigValue, PluginInfo } from '@/domain/entities'
import { useT } from '@/i18n/use-t'
import { cn } from '@/lib/cn'
import { ACCESS_KEYS, accessOf, splitScopes } from './connector-access'
import { ConnectorAccess } from './ConnectorAccess'
import { CONNECTOR_GUIDES, GOOGLE_PERSONAL_SETUP, MICROSOFT_BASE_SCOPES, PERMISSION_GUIDES, type GuideStep } from './connector-guide'
import { McpServerList } from './McpServerList'
import { pluginErrorText } from './plugin-form'
import { PluginConfigForm } from './PluginConfigForm'
import { barBtn, ReaderSection, saveBtn } from './reader-parts'
import type { ConnectorApi } from './use-connector'

/** A value to paste in the provider's console, with a copy button that confirms for a moment. */
function CopyValue({ value }: { value: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void navigator.clipboard.writeText(value).then(() => {
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    })
  }
  return (
    <div className="mt-2 flex max-w-[60ch] items-start gap-2 rounded-lg bg-muted/60 py-1.5 pl-2.5 pr-1.5">
      <code className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] py-0.5 font-mono text-[12px]">{value}</code>
      <button
        type="button"
        onClick={copy}
        aria-label={t(copied ? 'desktop.plugins.connector.copied' : 'desktop.plugins.connector.copy')}
        title={t(copied ? 'desktop.plugins.connector.copied' : 'desktop.plugins.connector.copy')}
        className="focus-ring flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-foreground/10 hover:text-foreground"
      >
        {copied ? <Check className="h-3.5 w-3.5" aria-hidden /> : <Copy className="h-3.5 w-3.5" aria-hidden />}
      </button>
    </div>
  )
}

/** A link to a provider's console. The webview ignores ordinary external links, so the shell opens it in the browser. */
function ConsoleLink({ url, label }: { url: string; label: string }) {
  const open = () => (isTauri() ? void openExternalUrl(url).catch(() => {}) : void window.open(url, '_blank', 'noopener'))
  return (
    <button type="button" onClick={open} className="focus-ring inline-flex cursor-pointer items-center gap-1.5 rounded text-[13px] font-medium underline decoration-foreground/30 underline-offset-[3px] hover:decoration-foreground">
      {label}
      <ExternalLink className="h-3.5 w-3.5" aria-hidden />
    </button>
  )
}

/** One step of the guide: what to do, the console page to open and the value to paste. */
function Step({ id, step, index, scopes }: { id: string; step: GuideStep; index: number; scopes: string }) {
  const t = useT()
  const base = `desktop.plugins.connector.guide.${id}.${step.key}`
  return (
    <li className="flex gap-3.5">
      <span aria-hidden className="mt-px flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-foreground/[0.07] text-xs font-semibold tabular-nums">
        {index + 1}
      </span>
      <div className="min-w-0 flex-1 pb-6">
        <p className="text-[13.5px] font-semibold leading-6">{t(`${base}Title`)}</p>
        <p className="max-w-[65ch] text-[13px] leading-relaxed text-muted-foreground">{t(`${base}Text`)}</p>
        {step.copy ? <CopyValue value={step.copy === 'scopes' ? scopes : step.copy} /> : null}
        {step.url ? (
          <div className="mt-2">
            <ConsoleLink url={step.url} label={t('desktop.plugins.connector.openConsole')} />
          </div>
        ) : null}
      </div>
    </li>
  )
}

/** Who is connected, and the action that changes it. */
function Account({ google, connector }: { google: boolean; connector: ConnectorApi }) {
  const t = useT()
  const { status, signingIn, error } = connector
  const signedIn = status?.signedIn === true
  const text = signingIn
    ? t('desktop.plugins.connector.waiting')
    : signedIn
      ? t('desktop.plugins.connector.connectedHint')
      : status?.configured
        ? t('desktop.plugins.connector.readyHint')
        : t('desktop.plugins.connector.notConfiguredHint')
  return (
    <ReaderSection title={t('desktop.plugins.connector.accountTitle')}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-border bg-card px-5 py-4">
        <span aria-hidden className={cn('flex h-9 w-9 shrink-0 items-center justify-center rounded-full', signedIn ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300' : 'bg-foreground/[0.06] text-muted-foreground')}>
          {signedIn ? <Check className="h-[18px] w-[18px]" /> : <UserRound className="h-[18px] w-[18px]" />}
        </span>
        <div role="status" className="min-w-0 flex-1 basis-[220px]">
          <p className="truncate text-[13.5px] font-semibold">{signedIn ? (status.account ?? t('desktop.plugins.connector.connected')) : t('desktop.plugins.connector.notConnected')}</p>
          <p className="text-[12.5px] text-muted-foreground">{text}</p>
        </div>
        {signingIn ? (
          <button type="button" onClick={connector.cancel} className={barBtn}>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
            {t('desktop.plugins.mcpCancel')}
          </button>
        ) : signedIn ? (
          <button type="button" onClick={() => void connector.signOut()} className={barBtn}>
            {t('desktop.plugins.connector.signOut')}
          </button>
        ) : status?.configured ? (
          <button
            type="button"
            onClick={() => void connector.signIn()}
            className={saveBtn}
          >
            {t(google ? 'desktop.plugins.connector.signInGoogle' : 'desktop.plugins.connector.signInMicrosoft')}
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-2.5 max-w-[72ch] whitespace-pre-wrap break-words text-[13px] text-destructive">
          {error}
        </p>
      ) : null}
      {status?.warning ? (
        <p role="alert" className="mt-2.5 flex max-w-[72ch] items-start gap-2 text-[13px] text-amber-800 dark:text-amber-200">
          <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{t('desktop.plugins.connector.warning', { error: status.warning })}</span>
        </p>
      ) : null}
    </ReaderSection>
  )
}

/**
 * A guide under a form, as a disclosure closing its card.
 *
 * @param title what the guide explains
 * @param initiallyOpen open until the user chooses otherwise
 * @param intro shown before the steps
 */
function Guide({ id, title, steps, scopes, initiallyOpen = false, intro }: { id: 'gmail' | 'microsoft'; title: string; steps: GuideStep[]; scopes: string; initiallyOpen?: boolean; intro?: ReactNode }) {
  const [opened, setOpened] = useState<boolean | null>(null)
  const panel = useId()
  const open = opened ?? initiallyOpen
  // Google's console wants one permission per line; Microsoft's list also needs the sign-in ones.
  const list = splitScopes(scopes)
  const toPaste = id === 'gmail' ? list.join('\n') : [...list, ...MICROSOFT_BASE_SCOPES].join('\n')
  return (
    <div className="border-t border-border">
      <button type="button" aria-expanded={open} aria-controls={panel} onClick={() => setOpened(!open)} className="focus-ring flex w-full cursor-pointer items-center gap-2.5 rounded-b-2xl px-5 py-3.5 text-left text-[13px] font-medium transition-colors hover:bg-foreground/[0.035]">
        <ChevronRight className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none', open && 'rotate-90')} aria-hidden />
        {title}
      </button>
      {open ? (
        <div id={panel} className="px-5 pt-2">
          {intro}
          <ol>
            {steps.map((step, i) => (
              <Step key={step.key} id={id} step={step} index={i} scopes={toPaste} />
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  )
}

/** The sections of a connector: account, company app (values and guide), what its server may do, and the server. */
export function ConnectorSetup({ plugin, connector }: { plugin: PluginInfo; connector: ConnectorApi }) {
  const t = useT()
  const { plugins } = useData()
  const id = plugin.id === GMAIL_PLUGIN_ID ? 'gmail' : 'microsoft'
  /** Saved settings; null until read. Needed by the access form, the guide and the server's command line. */
  const [stored, setStored] = useState<Record<string, PluginConfigValue> | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const label = (key: string) => ({ title: t(`desktop.plugins.connector.fields.${id}.${key}`), description: t(`desktop.plugins.connector.fields.${id}.${key}_hint`) })
  const appFields = plugin.configFields.filter((f) => !(ACCESS_KEYS as readonly string[]).includes(f.key))
  const labels = Object.fromEntries(appFields.map((f) => [f.key, label(f.key)]))

  const load = useCallback(
    () =>
      plugins
        .configGet(plugin.id)
        .then(setStored)
        .catch((err: unknown) => setLoadError(pluginErrorText(err, t))),
    [plugins, plugin.id, t],
  )
  useEffect(() => void load(), [load])

  const saveAccess = async (values: Record<string, string | null>) => {
    try {
      await plugins.configSet(plugin.id, values)
      await load()
      // New permissions end the current sign-in: the account card must say so at once.
      connector.refresh()
      return null
    } catch (err) {
      return pluginErrorText(err, t)
    }
  }
  const access = accessOf(plugin.configFields, stored ?? {})

  return (
    <>
      <Account google={id === 'gmail'} connector={connector} />
      <ReaderSection title={t('desktop.plugins.connector.appTitle')} lead={t('desktop.plugins.connector.appLead')}>
        <div className="rounded-2xl border border-border bg-card">
          <div className="px-5 py-5">
            <PluginConfigForm plugin={plugin} bare exclude={ACCESS_KEYS} labels={labels} onSaved={connector.refresh} />
          </div>
          {/* Folded once the app is configured: whoever only signs in does not need it. */}
          <Guide
            id={id}
            title={t('desktop.plugins.connector.guideToggle')}
            steps={CONNECTOR_GUIDES[id]}
            scopes={access.scopes}
            initiallyOpen={connector.status?.configured === false}
            intro={
              id === 'gmail' ? (
                <div className="mb-6 rounded-xl bg-muted/50 px-3.5 py-3">
                  <p className="mb-1.5 max-w-[65ch] text-[13px] leading-relaxed">{t('desktop.plugins.connector.personalText')}</p>
                  <ConsoleLink url={GOOGLE_PERSONAL_SETUP} label={t('desktop.plugins.connector.personalLink')} />
                </div>
              ) : null
            }
          />
        </div>
      </ReaderSection>
      <ReaderSection title={t('desktop.plugins.connector.accessTitle')} lead={t(`desktop.plugins.connector.accessLead_${id}`)}>
        {stored ? (
          <div className="rounded-2xl border border-border bg-card">
            <ConnectorAccess plugin={plugin} stored={stored} onSave={saveAccess} />
            <Guide id={id} title={t('desktop.plugins.connector.changeToggle')} steps={PERMISSION_GUIDES[id]} scopes={access.scopes} />
          </div>
        ) : loadError ? (
          <p role="alert" className="text-[13px] text-destructive">
            {loadError}
          </p>
        ) : null}
      </ReaderSection>
      <McpServerList plugin={plugin} connector={{ ready: connector.status?.signedIn === true, hideTarget: access.command !== null }} />
    </>
  )
}
