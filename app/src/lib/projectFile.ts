// Сохранение и открытие проектов (.jcproj), недавние проекты, автосохранение.
import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { reconnectProjectMedia } from '@/engine/media'
import { getSetting, readAppFile, setSetting, writeAppFile, type RecentProject } from '@/lib/settings'
import { appVersion } from '@/lib/updates'
import { load, PROJECT_EXT, serialize, useEditor, type ProjectFile } from '@/store/editor'

export type { RecentProject }

const AUTOSAVE_FILE = 'autosave.jcproj'

// ---------------------------------------------------------------- недавние

export const getRecents = () => getSetting('recents')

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
  setSetting('recents', [r, ...getRecents().filter((x) => x.path !== path)].slice(0, 15))
}

export function removeRecent(path: string) {
  setSetting('recents', getRecents().filter((x) => x.path !== path))
}

const baseName = (p: string) => (p.split('/').pop() ?? p).replace(new RegExp(`\\.${PROJECT_EXT}$`), '')

// ---------------------------------------------------------------- сохранение

/** Сохранить проект: ⌘S перезаписывает текущий файл, ⌘⇧S спрашивает путь. */
export async function saveProject(saveAs = false): Promise<boolean> {
  const file = serialize(await appVersion())
  try {
    let path = useEditor.getState().projectPath
    if (!path || saveAs) {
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
    await invoke('save_file', new TextEncoder().encode(JSON.stringify(file, null, 2)), {
      headers: { 'x-path': encodeURIComponent(path) },
    })
    useEditor.setState({ projectPath: path, lastAction: 'Проект сохранён' })
    addRecent(path, file)
    toast.success('Проект сохранён', { description: path })
    return true
  } catch (e) {
    toast.error(`Не удалось сохранить проект: ${String(e)}`)
    return false
  }
}

// ---------------------------------------------------------------- открытие

/** Подключить медиа после загрузки; отсутствующие — окно с вариантами. */
async function afterLoad() {
  const missing = await reconnectProjectMedia()
  if (missing.length) useEditor.setState({ missingMedia: missing })
}

export async function openProjectPath(path: string): Promise<boolean> {
  try {
    const file = JSON.parse(await invoke<string>('read_text', { path })) as ProjectFile
    load(file, path)
    addRecent(path, file)
    useEditor.setState({ startOpen: false, startCancelable: false })
    await afterLoad()
    return true
  } catch (e) {
    toast.error(`Не удалось открыть проект: ${String(e).replace(/^Error: /, '')}`)
    return false
  }
}

/** Диалог «Открыть проект…». */
export async function openProject() {
  const p = await open({ multiple: false, filters: [{ name: 'Проект JurasCodec', extensions: [PROJECT_EXT] }] })
  if (typeof p === 'string') await openProjectPath(p)
}

// ---------------------------------------------------------------- автосохранение

let autosaveText: string | null = null

/** Прочитать автосохранение при запуске (для стартового экрана). */
export async function loadAutosave() {
  autosaveText = await readAppFile(AUTOSAVE_FILE).catch(() => null)
}

/** Автосохранение несохранённой работы в файл программы (на случай сбоя). */
export function startAutosave() {
  let timer = 0
  useEditor.subscribe((s, prev) => {
    if (s.doc === prev.doc && s.project === prev.project && s.notes === prev.notes && s.media === prev.media) return
    if (s.startOpen) return
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      autosaveText = JSON.stringify({ ...serialize(), path: useEditor.getState().projectPath })
      void writeAppFile(AUTOSAVE_FILE, autosaveText).catch(() => {})
    }, 1500)
  })
}

export function autosaveInfo(): { name: string; modified: string; events: number } | null {
  try {
    const f = JSON.parse(autosaveText ?? 'null') as ProjectFile | null
    if (!f || (!f.doc.events.length && !f.media.length)) return null
    return { name: f.project.name, modified: f.modified ?? '', events: f.doc.events.length }
  } catch {
    return null
  }
}

/** Восстановить последнее автосохранение. */
export async function restoreAutosave(): Promise<boolean> {
  if (!autosaveText) return false
  try {
    const file = JSON.parse(autosaveText) as ProjectFile & { path?: string | null }
    load(file, file.path ?? null)
    useEditor.setState({ startOpen: false, startCancelable: false })
    await afterLoad()
    return true
  } catch {
    return false
  }
}
