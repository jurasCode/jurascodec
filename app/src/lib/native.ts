// Мост к нативной оболочке Tauri. В обычном браузере ничего не делает.
import { commands } from '@/lib/hotkeys'

export const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window

/** Пункты нативного меню macOS приходят событием `menu` с id команды. */
export async function connectNative() {
  if (!isTauri) return
  const { listen } = await import('@tauri-apps/api/event')
  await listen<string>('menu', (e) => commands.find((c) => c.id === e.payload)?.run())
}
