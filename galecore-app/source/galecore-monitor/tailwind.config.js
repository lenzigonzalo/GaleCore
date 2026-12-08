/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{js,jsx,ts,tsx}'],
  theme: {
    extend: {
      // Escala cerrada de la guía (§4); las claves viejas quedan en el rol más cercano.
      fontSize: {
        xs: ['14px', '20px'],     // etiqueta
        sm: ['15px', '22px'],     // fila o control
        base: ['16px', '24px'],   // lectura
        md: ['18px', '24px'],     // título de sección
        lg: ['20px', '28px'],     // indicador
        xl: ['24px', '32px'],     // título de vista
        '2xl': ['32px', '40px'],  // cifra dominante
      },
      // Roles de color (§3.1): los valores viven en index.css.
      colors: {
        canvas: 'var(--canvas)', surface: 'var(--surface)', control: 'var(--control)', elevated: 'var(--elevated)',
        separator: 'var(--separator)', interaction: 'var(--interaction)', positive: 'var(--positive)',
        negative: 'var(--negative)', error: 'var(--error)', warning: 'var(--warning)', info: 'var(--info)',
        'bg-primary':   'var(--bg-primary)',
        'bg-secondary': 'var(--bg-secondary)',
        'bg-tertiary':  'var(--bg-tertiary)',
        'border-dark':  'var(--border-dark)',
        'text-primary': 'var(--text-primary)',
        'text-muted':   'var(--text-muted)',
        'green-gc':     'var(--green)',
        'red-gc':       'var(--red-gc)',
        'yellow-gc':    'var(--yellow-gc)',
        'blue-gc':      'var(--blue-gc)',
        'white-line':   'var(--white-line)',
      },
      borderRadius: { control: 'var(--radius-control)', panel: 'var(--radius-panel)', large: 'var(--radius-large)' },
      fontFamily: {
        mono: ['JetBrains Mono', 'Fira Code', 'Consolas', 'monospace'],
        sans: ['DM Sans', 'Segoe UI', 'sans-serif'],
      },
    },
  },
  plugins: [require('@tailwindcss/forms')],
};
