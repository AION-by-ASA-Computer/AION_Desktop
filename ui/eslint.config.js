import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // `legacy` is the pre-rebuild reference code (not compiled, removed in the final cleanup phase).
  globalIgnores(['dist', 'legacy']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // Adapters that replace chat-ui modules must keep the original signatures, so some
      // parameters are intentionally unused; the leading underscore marks them as such.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // `domain/sse/*` is copied unchanged from AION_Agents chat-ui (docs/ui-port-manifest.md) so it
    // can be diffed against future vendor updates; it is not restyled to our lint rules.
    files: ['src/domain/sse/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
      'no-empty': 'off',
      'no-useless-assignment': 'off',
    },
  },
  {
    // Files copied from AION_Agents chat-ui keep the vendor's loose typing and structure so they
    // stay diffable against upstream (docs/ui-port-manifest.md); only the rules that the vendor
    // code breaks by design are relaxed, and only for these files.
    files: [
      'src/chat/components/TurnTimeline.tsx',
      'src/chat/components/MermaidBlock.tsx',
      'src/chat/lib/merge-chat-history.ts',
    ],
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
  {
    // The vendor files below export a helper next to their component (fast refresh is a dev-only
    // nicety; splitting the files would diverge from upstream) or sync state from an effect.
    files: [
      'src/chat/components/AgentStepLabel.tsx',
      'src/chat/components/ChatMarkdown.tsx',
      'src/chat/components/CodeArtifactBlock.tsx',
    ],
    rules: { 'react-refresh/only-export-components': 'off', 'react-hooks/set-state-in-effect': 'off' },
  },
])
