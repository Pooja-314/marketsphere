import { FlatCompat } from '@eslint/eslintrc';
const compat = new FlatCompat({ baseDirectory: import.meta.dirname });
export default [
  ...compat.extends('next/core-web-vitals', 'next/typescript'),
  // Product art is SVG (next/image does not optimise SVG); API payloads are typed at the boundary.
  { rules: { '@typescript-eslint/no-explicit-any': 'off', '@next/next/no-img-element': 'off' } },
  { ignores: ['.next/**', 'playwright-report/**', 'test-results/**'] }
];
