import type { Config } from 'tailwindcss';

const primary = '#FF5200';
const accent = '#E04800';
const ink = '#5A2410';
const muted = '#8F5238';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        peach: { 50: '#FFF6F1', 100: '#FFEBE0', 200: '#FFD8C4', 300: '#FFB592', 400: '#FF7A36', 500: primary },
        mango: '#FF6A1A',
        cocoa: { DEFAULT: ink, soft: muted },
        accent,
        swiggy: {
          orange: primary, 'orange-dark': accent, 'orange-ink': accent, 'orange-soft': '#FFEBE0',
          green: '#17804F', 'green-soft': '#EFFAF3', ink, muted, canvas: '#FFF6F1',
          bg: '#FFF6F1', line: '#FFD8C4', charcoal: ink, veg: '#17804F', nonveg: '#C0392B',
        },
        sg: {
          orange: primary, 'orange-hover': '#FF6A1A', salt: '#FFEBE0', 'tint-soft': '#FFF6F1', 'tint-mid': '#FFD8C4',
          amber: '#FF9A5C', 'amber-ink': accent, 'orange-ink': accent, surface: '#FFF6F1', heading: ink,
          muted, line: '#FFD8C4', 'im-blue': accent, 'im-tint': '#FFEBE0', 'im-mid': '#FFB592',
          mint: '#FFD8C4', 'mint-bright': '#FFEBE0', 'mint-deep': accent, veg: '#17804F', danger: '#D64533',
          'danger-ink': '#B3362A', 'im-hover': '#C73F00',
        },
        loop: { DEFAULT: primary, dark: accent, soft: '#FFEBE0' },
        dineout: { mint: '#FFD8C4', 'mint-bright': '#FFEBE0', deep: accent, plum: '#FFD8C4', gold: '#FF9A5C', DEFAULT: accent, soft: '#FFEBE0' },
        ink,
        paper: '#FFF6F1',
        black: '#C74000',
      },
      fontFamily: {
        sans: ['var(--font-body)', 'system-ui', 'sans-serif'],
        display: ['var(--font-display)', 'var(--font-body)', 'system-ui', 'sans-serif'],
      },
      zIndex: {
        base: '0', raised: '10', 'section-header': '20', 'floating-bar': '30', 'shell-nav': '40',
        robot: '45', backdrop: '50', sheet: '60', modal: '70', toast: '80', 'skip-link': '90',
      },
      boxShadow: {
        'sg-soft': '0 16px 40px -20px rgba(255,82,0,.35)',
        card: '0 8px 24px -12px rgba(255,82,0,.3)',
        nav: '0 -4px 20px rgba(255,82,0,.14)',
        'sw-card': '0 8px 24px -12px rgba(255,82,0,.3)',
        'sw-float': '0 14px 34px -10px rgba(255,82,0,.45)',
        'sw-nav': '0 10px 30px -8px rgba(255,82,0,.4)',
        glow: '0 10px 26px -8px rgba(255,82,0,.7)',
      },
    },
  },
  plugins: [],
};

export default config;