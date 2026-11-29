// События настольной оболочки: перетаскивание файлов из Finder и открытие .jcproj двойным щелчком.
import { toast } from 'sonner'
import { importPaths, MEDIA_EXTENSIONS } from '@/engine/media'
import { isTauri } from '@/lib/native'
import { openProjectPath } from '@/lib/projectFile'
import { PROJECT_EXT } from '@/store/editor'

const ext = (p: string) => p.split('.').pop()?.toLowerCase() ?? ''

/** Открыть файлы: проекты — открываются, медиа — импортируются (и, если указана точка, кладутся на таймлайн). */
export async function openPaths(paths: string[], point?: { x: number; y: number }) {
  const project = paths.find((p) => ext(p) === PROJECT_EXT)
  if (project) return void openProjectPath(project)
  const media = paths.filter((p) => MEDIA_EXTENSIONS.includes(ext(p)))
  if (!media.length) {
    toast.error('Этот тип файлов не поддерживается')
    return
  }
  const ids = await importPaths(media)
  if (point && ids.length) window.dispatchEvent(new CustomEvent('jc:native-drop', { detail: { ids, ...point } }))
}

export async function connectNativeEvents() {
  if (!isTauri) return
  const [{ invoke }, { listen }, { getCurrentWebview }] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
    import('@tauri-apps/api/webview'),
  ])
  // файлы, которыми программу запустили (двойной щелчок по .jcproj)
  const pending = await invoke<string[]>('take_pending_open')
  if (pending.length) void openPaths(pending)
  await listen<string[]>('open-files', (e) => {
    void invoke('take_pending_open')
    void openPaths(e.payload)
  })
  // перетаскивание из Finder: позиция в физических пикселях окна
  await getCurrentWebview().onDragDropEvent((e) => {
    if (e.payload.type !== 'drop') return
    const dpr = window.devicePixelRatio || 1
    void openPaths(e.payload.paths, { x: e.payload.position.x / dpr, y: e.payload.position.y / dpr })
  })
}
