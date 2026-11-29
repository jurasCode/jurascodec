import { toast } from 'sonner'
import { load, serialize, useEditor, type ProjectFile } from '@/store/editor'

const AUTOSAVE_KEY = 'jurascodec.autosave'

type SaveHandle = { createWritable(): Promise<{ write(d: Blob): Promise<void>; close(): Promise<void> }> }
let handle: SaveHandle | null = null

/** Сохранение проекта. Медиафайлы не копируются — только ссылки по имени и размеру. */
export async function saveProject(saveAs = false) {
  const data = JSON.stringify(serialize(), null, 2)
  const blob = new Blob([data], { type: 'application/json' })
  const name = `${useEditor.getState().project.name || 'project'}.jcproj`
  const w = window as unknown as {
    showSaveFilePicker?: (o: unknown) => Promise<SaveHandle & { name: string }>
  }
  try {
    if (w.showSaveFilePicker) {
      if (!handle || saveAs) {
        const h = await w.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: 'Проект JurasCodec', accept: { 'application/json': ['.jcproj'] } }],
        })
        handle = h
        useEditor.setState((s) => ({ project: { ...s.project, name: h.name.replace(/\.jcproj$/, '') } }))
      }
      const out = await handle.createWritable()
      await out.write(blob)
      await out.close()
    } else {
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = name
      a.click()
      setTimeout(() => URL.revokeObjectURL(a.href), 1000)
    }
    toast.success('Проект сохранён')
  } catch (e) {
    if ((e as Error).name !== 'AbortError') toast.error('Не удалось сохранить проект')
  }
}

export async function openProject() {
  const input = document.createElement('input')
  input.type = 'file'
  input.accept = '.jcproj,application/json'
  input.onchange = async () => {
    const f = input.files?.[0]
    if (!f) return
    try {
      load(JSON.parse(await f.text()) as ProjectFile)
      handle = null
      toast.info('Проект открыт. Импортируйте медиафайлы заново — они переподключатся автоматически.')
    } catch (e) {
      toast.error(`Ошибка открытия: ${(e as Error).message}`)
    }
  }
  input.click()
}

/** Автосохранение структуры проекта в localStorage. */
export function startAutosave() {
  let timer = 0
  useEditor.subscribe((s, prev) => {
    if (s.doc === prev.doc && s.project === prev.project && s.notes === prev.notes) return
    clearTimeout(timer)
    timer = window.setTimeout(() => {
      try {
        localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(serialize()))
      } catch {
        /* хранилище переполнено — пропускаем */
      }
    }, 1000)
  })
}

export function restoreAutosave(): boolean {
  const raw = localStorage.getItem(AUTOSAVE_KEY)
  if (!raw) return false
  try {
    const file = JSON.parse(raw) as ProjectFile
    if (!file.doc.events.length && !file.media.length) return false
    load(file)
    return true
  } catch {
    return false
  }
}
