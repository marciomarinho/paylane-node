// Flat config. The point of this file is the `no-any` posture: the type-checked ruleset plus
// no-explicit-any means an escape hatch has to be argued for in review, not typed in silence.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/.next/**',
      '**/node_modules/**',
      'dashboard/src/lib/generated/**',
      'bench/**',
      'scripts/**',
      '**/*.mjs',
      // Plain-JS tool configuration: not part of any tsconfig project, and nothing the
      // type-checked ruleset can say anything useful about.
      '**/jest.config.js',
      '**/jest.int.config.js',
      // Next.js generates this, and it is regenerated on every build.
      'dashboard/next-env.d.ts',
      // Playwright's generated HTML report and run artifacts.
      'e2e/playwright-report/**',
      'e2e/results/**',
      '**/test-results/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/explicit-member-accessibility': ['error', { accessibility: 'no-public' }],
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        // `_`-prefixed names are intentional: unused handler args, and rest-destructuring used to
        // omit a key (`const { capturedAt: _omitted, ...rest } = event`).
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
      '@typescript-eslint/require-await': 'off',
      // Nest controllers legitimately declare `@Get() foo(): Promise<T>` returning non-awaited values.
      '@typescript-eslint/no-floating-promises': ['error', { ignoreVoid: true }],
      eqeqeq: ['error', 'smart'],
      'no-console': ['error', { allow: ['warn', 'error'] }],
    },
  },
  {
    // Integration specs defer loading the app until the container's URL is in the environment
    // (config is read at import time). That is a synchronous require() — a dynamic import() in a
    // CommonJS file has real ESM semantics under `module: node20`, which is not what is wanted.
    files: ['**/*.int-spec.ts'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/consistent-type-imports': [
        'error',
        { fixStyle: 'inline-type-imports', disallowTypeAnnotations: false },
      ],
    },
  },
  {
    // Tests may reach past encapsulation to assert on internals.
    files: ['**/*.spec.ts', '**/*.int-spec.ts', 'e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-non-null-assertion': 'off',
    },
  },
  prettier,
);
