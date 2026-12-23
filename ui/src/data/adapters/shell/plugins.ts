/**
 * `plugins` port on the Tauri shell (`src-tauri/src/plugins/`).
 *
 * Role: thin wrapper over `ipc.ts`. Validation, the file dialog and the import safety checks live in Rust;
 * failures arrive as `PluginError` thanks to the error mapping in `ipc.ts`. Used by the composition root.
 */
import type { PluginsPort } from '@/data/plugins'
import * as ipc from './ipc'

/** Create the shell-backed plugins port. */
export function createShellPlugins(): PluginsPort {
  return {
    list: ipc.pluginList,
    importInspect: ipc.pluginImportInspect,
    importMcp: ipc.pluginImportMcp,
    linkInspect: ipc.pluginLinkInspect,
    marketInspect: ipc.pluginMarketInspect,
    marketplaceList: ipc.marketplaceList,
    marketplaceRefresh: ipc.marketplaceRefresh,
    marketplaceAdd: ipc.marketplaceAdd,
    marketplaceRemove: ipc.marketplaceRemove,
    marketplaceIcons: ipc.marketplaceIcons,
    pluginIcons: ipc.pluginIcons,
    setPermission: ipc.pluginPermissionSet,
    importInstall: ipc.pluginImportInstall,
    importDiscard: ipc.pluginImportDiscard,
    uninstall: ipc.pluginUninstall,
    readSkill: ipc.pluginSkillGet,
    readStagedSkill: ipc.pluginStagedSkillGet,
    getSkill: ipc.skillGet,
    createSkill: ipc.skillCreate,
    updateSkill: ipc.skillUpdate,
    deleteSkill: ipc.skillDelete,
    configGet: ipc.pluginConfigGet,
    configSet: ipc.pluginConfigSet,
    setLaunch: ipc.pluginLaunchSet,
    mcpAction: ipc.mcpAction,
    mcpCancel: ipc.mcpCancel,
    connectorStatus: ipc.connectorStatus,
    connectorSignIn: ipc.connectorSignIn,
    connectorCancel: ipc.connectorCancel,
    connectorSignOut: ipc.connectorSignOut,
  }
}
