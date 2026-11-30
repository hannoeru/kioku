import { defineConfig } from 'vite-plus'
import { dashboard } from './plugins.ts'

export default defineConfig({
  plugins: [
    dashboard(),
  ],
  build: {
    write: false,
    rolldownOptions: {
      input: 'src/main.ts',
    },
  },
})
