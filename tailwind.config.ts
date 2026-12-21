import typography from '@tailwindcss/typography'
import type { Config } from 'tailwindcss'

const config: Config = {
  content: ['./src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Vermelho de marca do protótipo (não é a identidade oficial do iFood).
        brand: { DEFAULT: '#ea1d2c', dark: '#b81420' }
      }
    }
  },
  plugins: [typography]
}

export default config
