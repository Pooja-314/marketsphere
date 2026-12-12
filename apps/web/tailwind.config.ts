import type { Config } from 'tailwindcss';
export default {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        emerald: { 950: '#04271D', 900: '#0B3D2E', 800: '#064E3B', 700: '#0A6048', 600: '#127A5C', 100: '#DCEFE6', 50: '#EEF7F2' },
        gold: { 600: '#B8954A', 500: '#D6B56D', 300: '#E8D3A2', 100: '#F6EDD8' },
        ivory: { DEFAULT: '#F7F5EF', 200: '#EFEBE0' },
        charcoal: { DEFAULT: '#171C1A', 700: '#202923', 400: '#84918A', 200: '#C9D0CB' },
        success: '#16A36A', warning: '#E9A23B', danger: '#DC5757'
      },
      fontFamily: { sans: ['"Manrope Variable"', 'Manrope', 'system-ui', 'sans-serif'], display: ['"Fraunces Variable"', 'Fraunces', 'Georgia', 'serif'] },
      boxShadow: {
        soft: '0 1px 2px rgba(23,28,26,.04), 0 8px 24px -12px rgba(23,28,26,.12)',
        lift: '0 2px 4px rgba(23,28,26,.05), 0 24px 48px -20px rgba(6,78,59,.35)',
        gold: '0 0 0 1px rgba(214,181,109,.45), 0 12px 32px -16px rgba(214,181,109,.6)'
      },
      borderRadius: { xl2: '1.25rem' },
      keyframes: {
        float: { '0%,100%': { transform: 'translateY(0) rotateX(var(--rx)) rotateY(var(--ry))' }, '50%': { transform: 'translateY(-14px) rotateX(var(--rx)) rotateY(var(--ry))' } },
        shimmer: { '100%': { transform: 'translateX(100%)' } },
        fadeUp: { from: { opacity: '0', transform: 'translateY(8px)' }, to: { opacity: '1', transform: 'none' } }
      },
      animation: { float: 'float 7s ease-in-out infinite', fadeUp: 'fadeUp .45s ease-out both' }
    }
  },
  plugins: []
} satisfies Config;
