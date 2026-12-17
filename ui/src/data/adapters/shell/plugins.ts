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
    importInstall: ipc.pluginImportInstall,
    importDiscard: ipc.pluginImportDiscard,
    uninstall: ipc.pluginUninstall,
    readSkill: ipc.pluginSkillGet,
    getSkill: ipc.skillGet,
    createSkill: ipc.skillCreate,
    updateSkill: ipc.skillUpdate,
    deleteSkill: ipc.skillDelete,
    configGet: ipc.pluginConfigGet,
    configSet: ipc.pluginConfigSet,
    mcpAction: ipc.mcpAction,
    mcpCancel: ipc.mcpCancel,
  }
}
