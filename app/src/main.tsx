import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

if (import.meta.env.DEV) {
  // доступ к движку из консоли для отладки
  void Promise.all([import('@/store/editor'), import('@/engine/player'), import('@/engine/media')]).then(
    ([editor, player, media]) => Object.assign(window, { __jc: { ...editor, ...player, ...media } }),
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
