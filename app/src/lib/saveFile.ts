import { invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'

/** Сохранить данные в файл через диалог macOS. Возвращает путь или null при отмене. */
export async function saveBlob(blob: Blob, suggestedName: string, ext: string): Promise<string | null> {
  const path = await save({ defaultPath: suggestedName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
  if (!path) return null
  await invoke('save_file', new Uint8Array(await blob.arrayBuffer()), { headers: { 'x-path': encodeURIComponent(path) } })
  return path
}
