/**
 * Steps to create the OAuth app of a connector, as data.
 *
 * Role: order, console links and values to paste for `ConnectorSetup.tsx`; the words are i18n keys
 * `desktop.plugins.connector.guide.<connector>.<step>Title|Text`. The permissions are not here: they are a setting of
 * the plugin that the user can change, so the guide shows the ones in force. The links must be allowed in `src-tauri/capabilities/default.json`.
 */

/** One step of a guide. */
export interface GuideStep {
  /** i18n sub-key. */
  key: string
  /** Page of the provider's console where the step is done. */
  url?: string
  /** Value to paste there; `scopes` stands for the permissions in force. */
  copy?: 'scopes' | (string & {})
}

/**
 * Permissions Microsoft also needs in the app, next to the ones on the service. Google has none to add: `openid` and
 * `email` are always granted.
 */
export const MICROSOFT_BASE_SCOPES = ['offline_access', 'openid', 'profile']

/**
 * Google's one-page setup for a single user ("personal mode"): it enables the APIs and creates the client for the
 * account that opens it, with no verification. `isAgent` turns on the option for AI agents, which Google requires.
 */
export const GOOGLE_PERSONAL_SETUP = 'https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp&clientType=desktop&isAgent=true'

/**
 * How to change the permissions later. First here, so that the list to paste is already the new one, then in the
 * provider's console, then a new sign-in, which is what grants them.
 */
export const PERMISSION_GUIDES: Record<'gmail' | 'microsoft', GuideStep[]> = {
  gmail: [{ key: 'changeHere' }, { key: 'changeApp', url: 'https://console.cloud.google.com/auth/scopes', copy: 'scopes' }, { key: 'changeSignIn' }],
  microsoft: [
    { key: 'changeHere' },
    { key: 'changeApp', url: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade', copy: 'scopes' },
    { key: 'changeSignIn' },
  ],
}

/** The guides to create the app, by i18n sub-key of the connector. */
export const CONNECTOR_GUIDES: Record<'gmail' | 'microsoft', GuideStep[]> = {
  gmail: [
    { key: 'apis', url: 'https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,gmailmcp.googleapis.com' },
    { key: 'audience', url: 'https://console.cloud.google.com/auth/audience' },
    { key: 'scopes', url: 'https://console.cloud.google.com/auth/scopes', copy: 'scopes' },
    { key: 'client', url: 'https://console.cloud.google.com/auth/clients' },
  ],
  microsoft: [
    { key: 'register', url: 'https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade' },
    { key: 'redirect', copy: 'http://localhost' },
    { key: 'scopes', copy: 'scopes' },
    { key: 'ids' },
  ],
}
