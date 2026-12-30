import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
  // Claude Code keeps git worktrees, whole copies of the repository, in .claude/worktrees/. Linting them too from the
  // main checkout takes twice the memory, more than ESLint's heap limit.
  globalIgnores(['**/dist/', '.tmp/', '.cache/', 'reports/', 'packages/vscode/out/', '.claude/worktrees/']),

  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,

  {
    languageOptions: {
      parserOptions: {
        // Finds each file's nearest tsconfig.json: that of an example.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Every control-statement body is a braced block, even a single statement.
      curly: ['error', 'all'],
      // Reported, but not blocking: loose typing can be tightened over time.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      '@typescript-eslint/no-unsafe-assignment': 'warn',
      '@typescript-eslint/no-unsafe-call': 'warn',
      '@typescript-eslint/no-unsafe-member-access': 'warn',
      '@typescript-eslint/no-unsafe-return': 'warn',
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      // NFR-012: an interface declares a contract, so it has methods and its
      // name starts with I. A data shape is a type instead.
      '@typescript-eslint/consistent-type-definitions': 'off',
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'TSInterfaceDeclaration:not(:has(TSMethodSignature, TSCallSignatureDeclaration, TSConstructSignatureDeclaration))',
          message: 'An interface without methods describes data: declare it as a type (NFR-012).',
        },
        {
          selector: 'TSInterfaceDeclaration[id.name!=/^I[A-Z]/]',
          message: 'An interface declares a contract: start its name with I (NFR-012).',
        },
      ],
      // Allow empty classes (placeholders, markers); still reject classes with only static members.
      '@typescript-eslint/no-extraneous-class': ['error', { allowEmpty: true }],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  },

  // The packages' sources and tests, in one program. A program for each
  // package would load the types of Node and of its dependencies again, and
  // ESLint keeps every program until it ends: it needed twice the memory.
  {
    files: ['packages/**/*.ts'],
    languageOptions: {
      parserOptions: {
        projectService: false,
        project: './tsconfig.lint.json',
      },
    },
  },

  // SYS-001: the system packages are what Tessere is built from, so they depend
  // only on each other, never on a component, the runtime or a distribution.
  {
    files: ['packages/system/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^@tessere/(?!(?:core|cli|console|dsl|manifest|schema)(?:/|$))',
              message:
                'A system package depends only on the other system packages: core, cli, console, dsl, manifest and schema (SYS-001).',
            },
          ],
        },
      ],
    },
  },

  // Root-level scripts and config files are plain JavaScript run by Node, outside any tsconfig.
  {
    files: ['**/*.{js,mjs,cjs}'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: {
      globals: globals.node,
    },
  },
);
