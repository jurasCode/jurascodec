// Журнал программы: ~/Library/Application Support/app.jurascodec.editor/debug.log
import { invoke } from '@tauri-apps/api/core'

export function log(...parts: unknown[]) {
  const line = `${new Date().toISOString()} ${parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p))).join(' ')}`
  console.info(line)
  void invoke('app_log', { line }).catch(() => {})
}

/** Дождаться окончания анализа медиа (готово / ошибка), не дольше timeoutMs. */
export async function waitMediaReady(id: string, timeoutMs = 30000) {
  const { useEditor } = await import('@/store/editor')
  const state = () => useEditor.getState().media.find((m) => m.id === id)?.status
  if (state() !== 'loading') return state()
  return new Promise<string | undefined>((resolve) => {
    const timer = setTimeout(() => {
      un()
      resolve(state())
    }, timeoutMs)
    const un = useEditor.subscribe(() => {
      if (state() !== 'loading') {
        clearTimeout(timer)
        un()
        resolve(state())
      }
    })
  })
}
