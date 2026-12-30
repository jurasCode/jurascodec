// Мост к нативной оболочке Tauri.
import { commands } from '@/lib/hotkeys'

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** Пункты нативного меню macOS приходят событием `menu` с id команды. */
export async function connectNative() {
  const { listen } = await import('@tauri-apps/api/event')
  await listen<string>('menu', (e) => {
    if(document.querySelector('[role=dialog],[role=alertdialog]'))return
    commands.find(c=>c.id===e.payload)?.run()
  })
}
