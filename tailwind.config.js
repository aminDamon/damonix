/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./src/renderer/index.html', './src/renderer/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: { sans: ['Vazirmatn', 'Inter', 'system-ui', 'sans-serif'] },
      keyframes: {
        fadeIn: { from: { opacity: 0 }, to: { opacity: 1 } },
      },
      // Single-accent monochrome palette. Colors that need Tailwind opacity
      // modifiers (bg-accent/20 ...) read an "R G B" channel variable.
      colors: {
        bg: 'rgb(var(--bg-rgb) / <alpha-value>)',
        surface: 'rgb(var(--surface-rgb) / <alpha-value>)',
        'surface-2': 'rgb(var(--surface-2-rgb) / <alpha-value>)',
        accent: 'rgb(var(--accent-rgb) / <alpha-value>)',
        'accent-dim': 'rgb(var(--accent-dim-rgb) / <alpha-value>)',
        'accent-glow': 'var(--accent-glow)',
        text: 'rgb(var(--text-rgb) / <alpha-value>)',
        'text-dim': 'var(--text-dim)',
        'text-mute': 'var(--text-mute)',
        line: 'var(--line)',
        border: 'var(--border)',
        'border-focus': 'var(--border-focus)',
        success: 'rgb(var(--success-rgb) / <alpha-value>)',
        warning: 'rgb(var(--warning-rgb) / <alpha-value>)',
        error: 'rgb(var(--error-rgb) / <alpha-value>)',
        info: 'rgb(var(--info-rgb) / <alpha-value>)',
      },

    },
  },
  plugins: [],
};
