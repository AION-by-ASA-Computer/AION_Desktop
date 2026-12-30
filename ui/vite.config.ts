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
  // The copied `domain/sse/reducer.ts` reads a Next.js build-time flag through `process.env`, which
  // does not exist in a browser/WebView. Pin it ("0": the legacy <plan> text parser is off; pi has
  // no Plan mode) instead of editing the copied file.
  define: { 'process.env.NEXT_PUBLIC_AION_PLAN_TEXT_PARSER': JSON.stringify('0') },
  resolve: {
    // One React copy only.
    dedupe: ['react', 'react-dom'],
    alias: [
      { find: /^@\//, replacement: path.join(uiDir, 'src') + '/' },
      // The Markdown parser decodes `&eacute;` and the like with this package, whose browser version needs a
      // page. The export of a chat parses Markdown in a worker, which has none (`chat-export/pdf.worker.ts`):
      // use everywhere the version made of a plain table.
      {
        find: /^decode-named-character-reference$/,
        replacement: path.join(uiDir, 'node_modules/decode-named-character-reference/index.js'),
      },
    ],
  },
  build: {
    // In kB. Three files stay above the default 500, and all load only when needed: the C++ grammar of the code
    // highlighter (787) and the PDF viewer (650), one module each, so they cannot be divided, and the charts (508).
    // What the app loads at the start is kept below 500 per file by the lazy screens (`App.tsx`) and the groups below.
    chunkSizeWarningLimit: 800,
    rolldownOptions: {
      output: {
        codeSplitting: {
          // Loaded at the start too, but as separate files that are read in parallel.
          groups: [
            { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 3 },
            { name: 'locales', test: /src[\\/]i18n[\\/]locales[\\/]/, priority: 3 },
            { name: 'katex', test: /node_modules[\\/]katex[\\/]/, priority: 2 },
            { name: 'markdown', test: /node_modules[\\/](react-markdown|remark-[^\\/]+|rehype-[^\\/]+|unified|micromark[^\\/]*|mdast-[^\\/]+|hast-[^\\/]+|property-information)[\\/]/, priority: 1 },
          ],
        },
      },
    },
  },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
})
