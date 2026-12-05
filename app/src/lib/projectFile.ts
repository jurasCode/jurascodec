// Сохранение и открытие проектов (.jcproj), недавние проекты, автосохранение.
import { invoke } from '@tauri-apps/api/core'
import { open, save } from '@tauri-apps/plugin-dialog'
import { toast } from 'sonner'
import { reconnectProjectMedia } from '@/engine/media'
import { confirmDiscard, markClean } from '@/lib/dirty'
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

export const BACKUPS_KEEP = 2

/**
 * Сохранить проект: ⌘S перезаписывает текущий файл, ⌘⇧S спрашивает путь.
 * Перед перезаписью предыдущая версия уходит в резервную копию «Имя.backup1.jcproj»
 * (хранится 2 копии: при появлении новой самая старая удаляется).
 */
export async function saveProject(saveAs = false, opts: { auto?: boolean } = {}): Promise<boolean> {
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
    const saved = useEditor.getState()
    await invoke('rotate_backups', { path, keep: BACKUPS_KEEP })
    await invoke('save_file', new TextEncoder().encode(JSON.stringify(file, null, 2)), {
      headers: { 'x-path': encodeURIComponent(path) },
    })
    // «чистым» считается именно то состояние, что записано (правки во время записи остаются несохранёнными)
    const now = useEditor.getState()
    useEditor.setState({ projectPath: path, lastAction: opts.auto ? 'Автосохранение' : 'Проект сохранён' })
    if (now.doc === saved.doc && now.project.name === saved.project.name) markClean()
    addRecent(path, file)
    if (opts.auto) toast('Проект автосохранён', { description: path, duration: 2000 })
    else toast.success('Проект сохранён', { description: path })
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
  // пропавшие файлы LUT: без них ролик выйдет без цветокоррекции — предупреждаем сразу
  const { missingLuts } = await import('@/lib/curves')
  const luts = await missingLuts(useEditor.getState().doc)
  if (luts.length) {
    const { toast } = await import('sonner')
    toast.warning(`Не найдены файлы LUT: ${luts.length}`, {
      description: `${luts.map((p) => p.split('/').pop()).join(', ')}. Выберите их заново в эффекте «LUT (.cube)», иначе цветокоррекция не применится.`,
      duration: 20000,
      action: {
        label: 'Найти в папке…',
        onClick: () =>
          void import('@/lib/curves').then(async ({ relinkLutsFromFolder }) => {
            const r = await relinkLutsFromFolder()
            if (r?.found) toast.success(`Переподключено LUT: ${r.found}${r.missing ? `, не найдено: ${r.missing}` : ''}`)
            else if (r) toast.error('В этой папке нужных файлов .cube нет')
          }),
      },
    })
  }
}

export async function openProjectPath(path: string, opts: { confirmed?: boolean } = {}): Promise<boolean> {
  if (!opts.confirmed && !(await confirmDiscard('открыть другой проект'))) return false
  try {
    const file = JSON.parse(await invoke<string>('read_text', { path })) as ProjectFile
    load(file, path)
    addRecent(path, file)
    useEditor.setState({ startOpen: false, startCancelable: false })
    markClean()
    await afterLoad()
    return true
  } catch (e) {
    toast.error(`Не удалось открыть проект: ${String(e).replace(/^Error: /, '')}`)
    return false
  }
}

/** Диалог «Открыть проект…». */
export async function openProject() {
  if (!(await confirmDiscard('открыть другой проект'))) return
  const p = await open({ multiple: false, filters: [{ name: 'Проект JurasCodec', extensions: [PROJECT_EXT] }] })
  if (typeof p === 'string') await openProjectPath(p, { confirmed: true })
}

// ---------------------------------------------------------------- автосохранение

let autosaveText: string | null = null

/** Прочитать автосохранение при запуске (для стартового экрана). */
export async function loadAutosave() {
  autosaveText = await readAppFile(AUTOSAVE_FILE).catch(() => null)
}

/** Автосохранение несохранённой работы в файл программы (на случай сбоя). */
/** Документ временно подменён (рендер ролика Студии Shorts) — автосохранения пропускаются. */
let docLocked = false
export const setDocLocked = (v: boolean) => (docLocked = v)

export function startAutosave() {
  let timer = 0
  useEditor.subscribe((s, prev) => {
    if (s.doc === prev.doc && s.project === prev.project && s.notes === prev.notes && s.media === prev.media) return
    if (s.startOpen || docLocked) return
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      if (docLocked) return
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
    markClean()
    // восстановленная работа не сохранена в файл проекта
    useEditor.setState({ dirty: true })
    await afterLoad()
    return true
  } catch {
    return false
  }
}

// ---------------------------------------------------------------- автосохранение в файл проекта

/** Каждые N минут (Параметры → Автосохранение) сохранять изменённый проект в его файл. */
export function startFileAutosave() {
  let last = Date.now()
  window.setInterval(() => {
    const min = getSetting('fileAutosaveMinutes')
    const s = useEditor.getState()
    if (!min || !s.dirty || !s.projectPath || s.startOpen || s.playing || s.gestureStart || docLocked) return
    if (Date.now() - last < min * 60_000) return
    last = Date.now()
    void saveProject(false, { auto: true })
  }, 15_000)
  // отсчёт интервала — от последнего сохранения
  useEditor.subscribe((s, p) => {
    if (p.dirty && !s.dirty) last = Date.now()
  })
}
