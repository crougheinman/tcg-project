import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';

// Flat config. Until now ESLint was never installed, so the two
// `eslint-disable-next-line react-hooks/exhaustive-deps` comments in the tree
// were inert — nothing was checking them.
export default tseslint.config(
  { ignores: ['dist', 'android', 'ios', 'node_modules'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.es2021 },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      // Vite HMR wants a module to export only components.
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // `_unused` is the project's existing convention for a deliberately
      // ignored binding (see the `_e` in CardView's drag handler).
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // The engine and the AI must be deterministic: online play replays the action log on both clients, so any clock or
    // unseeded random in here desyncs a match. Use the game's own rng (`s.rngState`, src/engine/rng.ts) instead.
    files: ['src/engine/**/*.ts', 'src/ai/**/*.ts'],
    ignores: ['**/__tests__/**'],
    rules: {
      'no-restricted-properties': [
        'error',
        { object: 'Math', property: 'random', message: 'Not deterministic: use the game rng (state.rngState).' },
        { object: 'crypto', property: 'randomUUID', message: 'Not deterministic: the engine must replay identically.' },
        { object: 'crypto', property: 'getRandomValues', message: 'Not deterministic: the engine must replay identically.' },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'Date', message: 'Clocks are not deterministic: the engine must replay identically.' },
        { name: 'performance', message: 'Clocks are not deterministic: the engine must replay identically.' },
      ],
    },
  },
  {
    // The card registry changes in one place: `registerCard` / `unregisterCard` / `patchCard` (src/cards/cards.ts). The fuzz oracle's
    // keyword sprinkling (it edits shipped defs for a stress game and restores them) is the one deliberate exception.
    files: ['**/*.{ts,tsx}'],
    ignores: ['src/cards/cards.ts', 'tools/qa/engine-fuzz.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        ...["AssignmentExpression[left.object.name='CARDS']", "AssignmentExpression[left.object.object.name='CARDS']", "UnaryExpression[operator='delete'][argument.object.name='CARDS']", "UnaryExpression[operator='delete'][argument.object.object.name='CARDS']"].map((selector) => ({
          selector,
          message: 'Do not write to CARDS: use registerCard / unregisterCard / patchCard from src/cards/cards.ts.',
        })),
      ],
    },
  },
  {
    // Tests and tooling: node globals, and `any` is fine in a fixture.
    files: ['**/__tests__/**', '*.config.{ts,js}'],
    languageOptions: { globals: { ...globals.node } },
    rules: { '@typescript-eslint/no-explicit-any': 'off' },
  },
);
