import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'

/** Сохранить данные в файл через диалог macOS. Возвращает путь или null при отмене. */
export async function saveBlob(blob: Blob, suggestedName: string, ext: string): Promise<string | null> {
  const path = await save({ defaultPath: suggestedName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
  if (!path) return null
  await invoke('save_file', new Uint8Array(await blob.arrayBuffer()), { headers: { 'x-path': encodeURIComponent(path) } })
  return path
}

/** Недописанный экспорт не должен затереть существующий файл при ошибке или отмене. */
export async function writeRender<T>(path: string, render: (temp: string) => Promise<T>, signal?: AbortSignal): Promise<T> {
  const { useEditor } = await import('@/store/editor')
  const s = useEditor.getState()
  if (s.projectPath === path || s.media.some((m) => m.path === path)) throw new Error('Выберите другое имя, этот файл используется в проекте')
  const dir = path.slice(0, path.lastIndexOf('/') + 1)
  const ext = path.match(/\.[a-z0-9]+$/i)?.[0] ?? ''
  const temp = `${dir}.jc-render-${crypto.randomUUID()}${ext}`
  try {
    signal?.throwIfAborted()
    const result = await render(temp)
    signal?.throwIfAborted()
    if (useEditor.getState().sessionId !== s.sessionId) throw new Error('Проект сменился во время экспорта')
    await invoke('commit_render_file', { temp, path })
    return result
  } catch (e) {
    await invoke('remove_render_file', { path: temp }).catch(() => {})
    throw e
  }
}
