import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { save } from '@tauri-apps/plugin-dialog'

/** Сохранить данные в файл через диалог macOS. Возвращает путь или null при отмене. */
export async function saveBlob(blob: Blob, suggestedName: string, ext: string): Promise<string | null> {
  const path = await save({ defaultPath: suggestedName, filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
  if (!path) return null
  await writeBlob(path,blob)
  return path
}

/** У PNG, таблиц и субтитров та же защита исходников, что у рендера видео. */
export async function writeBlob(path:string,blob:Blob,exclusive=false) {
  return writeRender(path,async temp=>{
    const data=new Uint8Array(await blob.arrayBuffer())
    await invoke('save_file',data,{headers:{'x-path':encodeURIComponent(temp)}})
  },undefined,exclusive)
}

const pathKey = (s: string) => s.normalize().toLowerCase()

/** У пакетного экспорта нет системного диалога замены. Занятые имена пропускаем. */
export async function batchPaths(dir: string, names: string[], signal: AbortSignal) {
  const used = new Set<string>()
  const next = new Map<string, number>()
  const free = new Map<string, string[]>()
  let pending = names.map((_, i) => i)
  while (pending.length) {
    signal.throwIfAborted()
    const paths = pending.map(i => {
      const base = names[i]
      const key = pathKey(base)
      let n = next.get(key) ?? 1
      let name: string
      do {
        name = n === 1 ? base : base.replace(/(\.[^.]+)?$/, ' (' + n + ')$1')
        n++
      } while (used.has(pathKey(name)))
      used.add(pathKey(name))
      next.set(key, n)
      return dir + '/' + name
    })
    const sizes = await invoke<(number | null)[]>('stat_paths', { paths })
    signal.throwIfAborted()
    if (sizes.length !== paths.length) throw new Error('Не удалось проверить имена файлов')
    pending = pending.filter((i, j) => {
      if (sizes[j] !== null) return true
      const base = names[i]
      if (!free.has(base)) free.set(base, [])
      free.get(base)!.push(paths[j])
      return false
    })
  }
  return names.map(base => free.get(base)!.shift()!)
}

/** Недописанный экспорт не должен затереть существующий файл при ошибке или отмене. */
export async function writeRender<T>(path: string, render: (temp: string) => Promise<T>, signal?: AbortSignal, exclusive = false): Promise<T> {
  const { useEditor } = await import('@/store/editor')
  const s = useEditor.getState()
  const key = pathKey(path)
  const checkPath = () => {
    const { projectPath, media, sessionId } = useEditor.getState()
    if (sessionId !== s.sessionId) throw new Error('Проект сменился во время экспорта')
    if ((projectPath && pathKey(projectPath) === key) ||
      media.some(m => (m.path && pathKey(m.path) === key) || (m.proxyUrl && m.proxyUrl === convertFileSrc(path)))) {
      throw new Error('Выберите другое имя, этот файл используется в проекте')
    }
  }
  checkPath()
  const dir = path.slice(0, path.lastIndexOf('/') + 1)
  const ext = path.match(/\.[a-z0-9]+$/i)?.[0] ?? ''
  const temp = `${dir}.jc-render-${crypto.randomUUID()}${ext}`
  try {
    signal?.throwIfAborted()
    const result = await render(temp)
    signal?.throwIfAborted()
    checkPath()
    await invoke('commit_render_file', { temp, path, exclusive })
    return result
  } catch (e) {
    await invoke('remove_render_file', { path: temp }).catch(() => {})
    throw e
  }
}
