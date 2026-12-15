/**
 * Vite configuration of the AION Desktop UI.
 *
 * Role: compiles our own code in `ui/src` (React 19 + Tailwind v4). The single alias `@/` points
 * to `ui/src`; nothing is compiled from the `vendor/aion-agent` submodule any more — the chat-ui
 * components we need were copied into `src` (see docs/ui-port-manifest.md). The pre-rebuild code
 * lives in `ui/legacy` as reference only and is not part of the build.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vitest/config'

const uiDir = path.dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
export default defineConfig({
  devtools: {
    // Remove this `apply` property to enable devtools for build as well
    apply: 'serve',
  },
  plugins: [tailwindcss(), react()],
  resolve: {
    // One React copy only.
    dedupe: ['react', 'react-dom'],
    alias: [{ find: /^@\//, replacement: path.join(uiDir, 'src') + '/' }],
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
})
