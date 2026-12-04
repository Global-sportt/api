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
      // Señal complementaria: comparte el umbral de 80 líneas con el ratchet
      // de scripts/ci/check-architecture.ts, pero no replica su cómputo. El
      // ratchet mide la firma de sobrecarga más larga; ESLint no visita los
      // nodos sin cuerpo que genera el parser para esas firmas. El gate que
      // bloquea sigue siendo el ratchet.
      'max-lines-per-function': ['warn', { max: 80 }],
    },
  },
);
