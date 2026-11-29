import { isTauri } from '@/lib/native'

/**
 * Сохранить файл: в настольной версии — нативный диалог macOS и запись через Rust,
 * в браузере — File System Access API или обычная загрузка.
 * Возвращает путь/имя сохранённого файла или null при отмене.
 */
export async function saveBlob(blob: Blob, suggestedName: string, ext: string): Promise<string | null> {
  if (isTauri) {
    const { save } = await import('@tauri-apps/plugin-dialog')
    const { invoke } = await import('@tauri-apps/api/core')
    const path = await save({ defaultPath: suggestedName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
    if (!path) return null
    const bytes = new Uint8Array(await blob.arrayBuffer())
    await invoke('save_file', bytes, { headers: { 'x-path': encodeURIComponent(path) } })
    return path
  }
  const w = window as unknown as {
    showSaveFilePicker?: (o: unknown) => Promise<{ name: string; createWritable(): Promise<{ write(b: Blob): Promise<void>; close(): Promise<void> }> }>
  }
  if (w.showSaveFilePicker) {
    try {
      const h = await w.showSaveFilePicker({ suggestedName, types: [{ description: ext.toUpperCase(), accept: { [blob.type || 'application/octet-stream']: [`.${ext}`] } }] })
      const out = await h.createWritable()
      await out.write(blob)
      await out.close()
      return h.name
    } catch (e) {
      if ((e as Error).name === 'AbortError') return null
    }
  }
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = suggestedName
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 5000)
  return suggestedName
}
