import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  // движок окна — WebKit из macOS 13+
  build: {
    target: 'safari16',
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'react', test: /node_modules\/(react|react-dom|scheduler)\// },
            { name: 'controls', test: /node_modules\/(@radix-ui|radix-ui|@floating-ui|react-remove-scroll|react-resizable-panels)\// },
            { name: 'icons', test: /node_modules\/lucide-react\// },
          ],
        },
      },
    },
  },
  // не открывать браузер: интерфейс работает только внутри программы
  server: { open: false },
})
