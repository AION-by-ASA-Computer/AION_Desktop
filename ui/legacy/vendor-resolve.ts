/**
 * Vite plugin: resolve bare imports made by the vendored chat-ui against `ui/node_modules`.
 *
 * Role: `vendor/aion-agent` is a read-only git submodule without its own `node_modules`
 * (the pnpm workspace only contains `ui`). Without this plugin an import such as
 * `react-markdown` inside `vendor/.../TurnTimeline.tsx` would not be found. The plugin
 * re-runs the resolution as if the import had been written in a file of `ui/`.
 *
 * It also swaps whole vendor files for our shims by absolute path (`redirects`). A plain alias
 * is not enough for that: vendor modules import siblings relatively (`../config`), which never
 * goes through the alias table, so the redirect has to act on the *resolved* file.
 * Used only by `ui/vite.config.ts`.
 */
import path from 'node:path'
import type { Plugin } from 'vite'

/**
 * Build the plugin.
 *
 * @param vendorDir absolute path of the vendored repository (imports from files under it are redirected)
 * @param uiDir absolute path of the `ui` package, whose `node_modules` hold the dependencies
 * @param redirects map from the absolute path of a vendor file (any extension) to the absolute
 *   path of the module that replaces it, however the vendor file was imported
 */
export function vendorResolve(vendorDir: string, uiDir: string, redirects: Record<string, string> = {}): Plugin {
  // Any file of `ui/` works as the virtual importer: only its directory matters for node resolution.
  const fakeImporter = path.join(uiDir, 'src', 'main.tsx')
  return {
    name: 'aion:vendor-resolve',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (!importer || !importer.startsWith(vendorDir + path.sep)) return null
      // Relative or `@/` import of a file we replace: resolve it normally, then swap the target.
      // Bare package imports are skipped here to avoid a pointless extra resolution.
      if (source.startsWith('.') || source.startsWith('@/')) {
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true })
        if (resolved && redirects[resolved.id]) return redirects[resolved.id]
      }
      // Only bare specifiers (packages); relative, absolute and virtual ids are left to Vite.
      if (source.startsWith('.') || source.startsWith('/') || source.startsWith('\0')) return null
      if (path.isAbsolute(source)) return null
      return this.resolve(source, fakeImporter, { ...options, skipSelf: true })
    },
  }
}
