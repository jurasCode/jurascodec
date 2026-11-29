import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { installAppShell } from '@/lib/appShell'
import { isTauri } from '@/lib/native'

const root = createRoot(document.getElementById('root')!)

if (!isTauri) {
  // интерфейс работает только внутри программы JurasCodec (нативные файлы, кодеки, обновления)
  root.render(
    <div className="flex h-full flex-col items-center justify-center gap-3 bg-background text-center text-sm text-muted-foreground">
      <img src="/logo.png" alt="" className="size-20 rounded-2xl" />
      <p className="text-base font-medium text-foreground">JurasCodec — программа для macOS</p>
      <p>
        Запустите приложение JurasCodec или <code className="rounded bg-muted px-1">npm run desktop:dev</code> для разработки.
      </p>
    </div>,
  )
} else {
  installAppShell()
  if (import.meta.env.DEV) {
    // доступ к движку из инспектора для отладки
    void Promise.all([import('@/store/editor'), import('@/engine/player'), import('@/engine/media')]).then(
      ([editor, player, media]) => Object.assign(window, { __jc: { ...editor, ...player, ...media } }),
    )
  }
  // настройки и автосохранение читаются с диска до первого кадра
  const [{ loadSettings }, { loadAutosave }] = await Promise.all([import('@/lib/settings'), import('@/lib/projectFile')])
  await Promise.all([loadSettings(), loadAutosave()])
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}
