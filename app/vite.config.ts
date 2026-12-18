import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  // движок окна — WebKit из macOS 13+
  build: { target: 'safari16' },
  // не открывать браузер: интерфейс работает только внутри программы
  server: { open: false },
})
