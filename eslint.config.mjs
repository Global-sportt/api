import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['dist/**', 'coverage/**', 'prisma/migrations/**'],
  },
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      // Señal temprana: el gate que bloquea es el ratchet de
      // scripts/ci/check-architecture.ts. Se cuenta la función completa,
      // igual que la métrica de líneas por método del presupuesto.
      'max-lines-per-function': ['warn', { max: 80 }],
    },
  },
);
