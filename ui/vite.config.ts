/**
 * Vite configuration of the AION Desktop UI.
 *
 * Role: compiles our own code in `ui/src` together with the chat-ui components of the
 * read-only submodule `vendor/aion-agent`, without modifying the latter. The adaptations
 * (Next.js shims, backend adapters) are plugged in through aliases, see docs/architettura.md,
 * section "Frontend chat-ui".
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vitest/config'
import { vendorResolve } from './vite/vendor-resolve.ts'
import pkg from './package.json' with { type: 'json' }

const uiDir = path.dirname(fileURLToPath(import.meta.url))
const repoDir = path.resolve(uiDir, '..')
const vendorDir = path.join(repoDir, 'vendor', 'aion-agent')
const chatUiDir = path.join(vendorDir, 'chat-ui')
const shims = path.join(uiDir, 'src', 'shims')

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
  plugins: [
    // `lib/config.ts` is imported relatively by the other vendor lib modules (`../config`), so the
    // alias below does not reach those imports; the redirect replaces the file wherever it is imported.
    vendorResolve(vendorDir, uiDir, {
      [path.join(chatUiDir, 'lib', 'config.ts')]: path.join(shims, 'lib-config.ts'),
    }),
    tailwindcss(),
    react(),
  ],
  resolve: {
    // One React copy only: vendor files must not pull a second instance.
    dedupe: ['react', 'react-dom'],
    // Order matters: the most specific aliases come first, `@/` last.
    alias: [
      { find: /^next\/link$/, replacement: path.join(shims, 'next-link.tsx') },
      { find: /^next\/navigation$/, replacement: path.join(shims, 'next-navigation.ts') },
      { find: /^next\/dynamic$/, replacement: path.join(shims, 'next-dynamic.tsx') },
      // apiBase() returns a sentinel origin that the local backend (src/backend/local) answers by
      // wrapping window.fetch, so the vendor's own HTTP client (lib/api/*) runs unmodified.
      { find: /^@\/lib\/config$/, replacement: path.join(shims, 'lib-config.ts') },
      // Explicit name for the untouched vendor modules (same target as `@/`; used by our backend code).
      { find: /^@chat-ui-original\//, replacement: chatUiDir + '/' },
      { find: /^@\//, replacement: chatUiDir + '/' },
    ],
  },
  // chat-ui reads these Next.js build-time variables; Vite has no `process` in the WebView.
  define: {
    'process.env.NEXT_PUBLIC_AION_API_URL': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_AION_ADMIN_UI_URL': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_AION_VERSION': JSON.stringify(pkg.version),
    'process.env.NEXT_PUBLIC_AION_PROMPT_DEBUG': JSON.stringify(''),
    'process.env.NEXT_PUBLIC_AION_PLAN_TEXT_PARSER': JSON.stringify(''),
  },
  server: {
    // The dev server must be allowed to serve files from the vendor submodule.
    fs: { allow: [repoDir] },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
})
