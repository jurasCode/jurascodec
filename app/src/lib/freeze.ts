import { toast } from 'sonner'
import { player } from '@/engine/player'
import { importPaths } from '@/engine/media'
import { timeToFrame } from '@/lib/time'
import { placeMedia, useEditor } from '@/store/editor'

/**
 * Стоп-кадр: кадр под курсором в полном разрешении сохраняется в PNG (рядом с проектом, папка «… — кадры»)
 * и ставится на новую верхнюю видеодорожку в позиции курсора.
 */
export async function insertFreezeFrame() {
  const { invoke } = await import('@tauri-apps/api/core')
  const s = useEditor.getState()
  const { project, cursor, projectPath } = s
  try {
    const c = document.createElement('canvas')
    player.render(c, { size: { w: project.width, h: project.height } })
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'))
    if (!blob) throw new Error('не удалось получить кадр')
    const dir = await invoke<string>('stills_dir', { projectPath })
    const path = `${dir}/${project.name || 'Кадр'} — кадр ${timeToFrame(cursor, project.fps)} (${Date.now() % 100000}).png`
    await invoke('save_file', new Uint8Array(await blob.arrayBuffer()), { headers: { 'x-path': encodeURIComponent(path) } })
    const [id] = await importPaths([path])
    if (!id) throw new Error('кадр не импортирован')
    // дожидаемся готовности медиа (размеры изображения)
    for (let i = 0; i < 50 && useEditor.getState().media.find((m) => m.id === id)?.status === 'loading'; i++) await new Promise((r) => setTimeout(r, 50))
    placeMedia(id, cursor, 'new:top')
    toast.success('Стоп-кадр вставлен', { description: path })
  } catch (e) {
    toast.error(`Стоп-кадр: ${(e as Error).message}`)
  }
}
