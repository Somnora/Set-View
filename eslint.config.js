// ESLint (flat config): `npm run lint`. Deliberately small: the type checker
// (tsc, noUnusedLocals) already covers most mistakes; this adds what it cannot.
//   - unused variables, imports and parameters (prefix _ to keep one on purpose)
//   - `any` (as any, : any): use a real type, `unknown`, or a narrow cast
//   - HTML sinks fed unescaped strings (scripts/eslint-rules.mjs)
//   - imports whose every name is a type but which still load the module
import tseslint from 'typescript-eslint';
import setview from './scripts/eslint-rules.mjs';

const unusedVars = [
  'error',
  { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true },
];

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', '.claude/**', 'Content/**', 'Source/**', 'src/generated/**', 'test/domain.test.ts'],
  },
  {
    files: ['src/**/*.ts', 'test/**/*.ts', 'vite.config.ts', 'vite.http.config.ts', 'vite.plugins.ts', 'vite.bridgeProxy.ts'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { '@typescript-eslint': tseslint.plugin, setview },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      '@typescript-eslint/no-unused-vars': unusedVars,
      '@typescript-eslint/no-explicit-any': 'error',
      // `import { type A } from './x.ts'` still loads x.ts at runtime (verbatimModuleSyntax):
      // an engine imported that way lands back in the boot bundle. Use `import type`.
      '@typescript-eslint/no-import-type-side-effects': 'error',
      'setview/no-unescaped-html': 'error',
      'no-control-regex': 'error',
    },
  },
  {
    files: ['scripts/**/*.mjs', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 2023, sourceType: 'module', globals: { process: 'readonly', console: 'readonly' } },
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: { 'no-unused-vars': unusedVars },
  },
);
