import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Swiggy palette. `loop` is kept as an alias of Swiggy Orange so existing screens inherit the new brand colour.
        swiggy: {
          orange: '#FC8019',
          'orange-dark': '#E26D0E',
          'orange-soft': '#FFF3E8',
          green: '#1BA672',
          'green-soft': '#F2FBF7',
          ink: '#02060C',
          muted: '#686B78',
          canvas: '#F0F0F5', bg: '#F0F0F5', line: '#E4E4EA',
          charcoal: '#02060C', // legacy alias of ink
          veg: '#0F8A65',
          nonveg: '#E43B4F',
        },
        loop: { DEFAULT: '#FC8019', dark: '#C25F05', soft: '#FFF3E8' },
        dineout: { DEFAULT: '#8C1D40', soft: '#FDECEF', plum: '#1E112A', gold: '#E6B86A' },
        ink: '#02060C',
        paper: '#F0F0F5',
      },
      fontFamily: { sans: ['"Plus Jakarta Sans"', 'system-ui', '-apple-system', '"Segoe UI"', 'Roboto', 'sans-serif'] },
      boxShadow: {
        card: '0 1px 2px rgba(2,6,12,.06), 0 4px 14px rgba(2,6,12,.06)', // legacy
        nav: '0 -2px 12px rgba(2,6,12,.06)', // legacy
        'sw-card': '0 2px 14px rgba(2, 6, 12, 0.06)',
        'sw-float': '0 8px 24px rgba(2, 6, 12, 0.14)',
        'sw-nav': '0 -4px 20px rgba(2, 6, 12, 0.06)',
      },
    },
  },
  plugins: [],
};

export default config;
