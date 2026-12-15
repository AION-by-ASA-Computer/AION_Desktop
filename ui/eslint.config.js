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
])
