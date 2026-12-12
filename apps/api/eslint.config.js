import js from '@eslint/js';
import tseslint from 'typescript-eslint';
export default tseslint.config(js.configs.recommended, ...tseslint.configs.recommended, {
  rules: {
    // pg rows are untyped at the driver boundary; tracked as warnings, not hidden.
    '@typescript-eslint/no-explicit-any': 'warn',
    '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }]
  }
}, { files: ['test/**'], rules: { '@typescript-eslint/no-explicit-any': 'off' } }, { ignores: ['dist/**', 'coverage/**'] });
