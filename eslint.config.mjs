// @ts-check
/**
 * ESLint 9 flat config — DrinkQuest backend (SEC-7A-24 / FASE 6.3.7D.11)
 *
 * Usa dependencias ya instaladas (sin paquetes nuevos):
 * - eslint + @eslint/js (transitivo)
 * - globals (transitivo vía @eslint/eslintrc)
 * - @typescript-eslint/parser + eslint-plugin
 * - eslint-plugin-prettier / eslint-config-prettier
 *
 * Alineado al template NestJS 11 (recommended-type-checked + Jest/Node globals).
 */
import eslint from '@eslint/js';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';

export default [
  {
    name: 'drinkquest/ignores',
    ignores: [
      'dist/**',
      'dist-seed/**',
      'node_modules/**',
      'coverage/**',
      'logs/**',
      'backups/**',
      // Copia anidada / artefactos locales — no son el árbol productivo lintado
      'backend/**',
      // Migraciones SQL y artefactos Prisma generados
      'prisma/migrations/**',
      '**/generated/**',
      'eslint.config.mjs',
    ],
  },
  eslint.configs.recommended,
  ...tsPlugin.configs['flat/recommended-type-checked'],
  eslintPluginPrettierRecommended,
  {
    name: 'drinkquest/typescript',
    files: ['**/*.ts'],
    languageOptions: {
      parser: tsParser,
      globals: {
        ...globals.node,
        ...globals.jest,
      },
      sourceType: 'commonjs',
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // NestJS / mocks: any es habitual en DI y specs; no se desactiva el resto del set
      '@typescript-eslint/no-explicit-any': 'off',
      // Coherencia Nest template: degradar a warn (no silenciar)
      '@typescript-eslint/no-floating-promises': 'warn',
      '@typescript-eslint/no-unsafe-argument': 'warn',
      // CRLF/LF en Windows + CI/Render
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
    },
  },
];
