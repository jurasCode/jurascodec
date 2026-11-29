// Сохранение и открытие проектов (.jcproj), недавние проекты, автосохранение.
import { toast } from 'sonner'
import { reconnectProjectMedia } from '@/engine/media'
import { isTauri } from '@/lib/native'
import { appVersion } from '@/lib/updates'
import { load, PROJECT_EXT, serialize, useEditor, type ProjectFile } from '@/store/editor'

const AUTOSAVE_KEY = 'jurascodec.autosave'
const RECENTS_KEY = 'jurascodec.recents'

export interface RecentProject {
  path: string
  name: string
  width: number
  height: number
  fps: number
  modified: string
  events: number
}

// ---------------------------------------------------------------- недавние

export function getRecents(): RecentProject[] {
  try {
    return JSON.parse(localStorage.getItem(RECENTS_KEY) ?? '[]') as RecentProject[]
  } catch {
    return []
  }
}

function addRecent(path: string, file: ProjectFile) {
  const r: RecentProject = {
    path,
    name: file.project.name,
    width: file.project.width,
    height: file.project.height,
    fps: file.project.fps,
    modified: file.modified ?? new Date().toISOString(),
    events: file.doc.events.length,
  }
  const list = [r, ...getRecents().filter((x) => x.path !== path)].slice(0, 15)
  localStorage.setItem(RECENTS_KEY, JSON.stringify(list))
}

export function removeRecent(path: string) {
  localStorage.setItem(RECENTS_KEY, JSON.stringify(getRecents().filter((x) => x.path !== path)))
}

const baseName = (p: string) => (p.split(/[\\/]/).pop() ?? p).replace(new RegExp(`\\.${PROJECT_EXT}$`), '')

async function invoke<T>(cmd: string, args?: Record<string, unknown>, opts?: { headers: Record<string, string> }) {
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<T>(cmd, args, opts)
}

// ---------------------------------------------------------------- сохранение

/** Сохранить проект. В настольной версии — в файл по пути (⌘S перезаписывает, ⌘⇧S спрашивает путь). */
export async function saveProject(saveAs = false): Promise<boolean> {
  const file = serialize(await appVersion())
  const json = JSON.stringify(file, null, 2)
  try {
    if (isTauri) {
      let path = useEditor.getState().projectPath
      if (!path || saveAs) {
        const { save } = await import('@tauri-apps/plugin-dialog')
        const picked = await save({
          defaultPath: `${file.project.name || 'Проект'}.${PROJECT_EXT}`,
          filters: [{ name: 'Проект JurasCodec', extensions: [PROJECT_EXT] }],
        })
        if (!picked) return false
        path = picked.endsWith(`.${PROJECT_EXT}`) ? picked : `${picked}.${PROJECT_EXT}`
        const name = baseName(path)
        useEditor.setState((s) => ({ project: { ...s.project, name } }))
        file.project = { ...file.project, name }
      }
      await invoke('save_file', new TextEncoder().encode(JSON.stringify(file, null, 2)) as unknown as Record<string, unknown>, {
        headers: { 'x-path': encodeURIComponent(path) },
      })
      useEditor.setState({ projectPath: path, lastAction: 'Проект сохранён' })
      addRecent(path, file)
      toast.success('Проект сохранён', { description: path })
      return true
    }
    // веб-версия: загрузка файла
    const a = document.createElement('a')
    a.href = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
    a.download = `${file.project.name || 'project'}.${PROJECT_EXT}`
    a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    toast.success('Проект сохранён')
    return true
  } catch (e) {
    toast.error(`Не удалось сохранить проект: ${String(e)}`)
    return false
  }
}

// ---------------------------------------------------------------- открытие

/** Подключить медиа после загрузки; отсутствующие — показать окно с вариантами. */
async function afterLoad() {
  const missing = await reconnectProjectMedia()
  if (missing.length) useEditor.setState({ missingMedia: missing })
}

export async function openProjectPath(path: string): Promise<boolean> {
  try {
    const text = await invoke<string>('read_text', { path })
    const file = JSON.parse(text) as ProjectFile
    load(file, path)
    addRecent(path, file)
    useEditor.setState({ startOpen: false })
    await afterLoad()
    return true
  } catch (e) {
    toast.error(`Не удалось открыть проект: ${String(e).replace(/^Error: /, '')}`)
    return false
  }
}

/** Диалог «Открыть проект…». */
export async function openProject() {
  if (isTauri) {
    const { open } = await import('@tauri-apps/plugin-dialog')
    const p = await open({ multiple: false, filters: [{ name: 'Проект JurasCodec', extensions: [PROJECT_EXT] }] })
    if (typeof p === 'string') await openProjectPath(p)
    return
  }
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = `.${PROJECT_EXT},application/json`
  input.onchange = async () => {
    const f = input.files?.[0]
    if (!f) return
    try {
      load(JSON.parse(await f.text()) as ProjectFile)
      useEditor.setState({ startOpen: false })
      await afterLoad()
    } catch (e) {
      toast.error(`Ошибка открытия: ${(e as Error).message}`)
    }
  }
  input.click()
}

// ---------------------------------------------------------------- автосохранение

/** Автосохранение структуры проекта в localStorage (на случай сбоя). */
export function startAutosave() {
  let timer = 0
  useEditor.subscribe((s, prev) => {
    if (s.doc === prev.doc && s.project === prev.project && s.notes === prev.notes && s.media === prev.media) return
    if (s.startOpen) return
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify({ ...serialize(), path: useEditor.getState().projectPath }))
      } catch {
        /* хранилище переполнено — пропускаем */
      }
    }, 1000)
  })
}

export function autosaveInfo(): { name: string; modified: string; events: number } | null {
  try {
    const f = JSON.parse(localStorage.getItem(AUTOSAVE_KEY) ?? 'null') as ProjectFile | null
    if (!f || (!f.doc.events.length && !f.media.length)) return null
    return { name: f.project.name, modified: f.modified ?? '', events: f.doc.events.length }
  } catch {
    return null
  }
}

/** Восстановить последнее автосохранение (несохранённая работа). */
export async function restoreAutosave(): Promise<boolean> {
  const raw = localStorage.getItem(AUTOSAVE_KEY)
  if (!raw) return false
  try {
    const file = JSON.parse(raw) as ProjectFile & { path?: string | null }
    load(file, file.path ?? null)
    useEditor.setState({ startOpen: false })
    await afterLoad()
    return true
  } catch {
    return false
  }
}
