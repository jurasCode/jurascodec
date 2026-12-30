// Общее состояние окна «Студия Shorts»: открыто ли, какой ролик выбран, идёт ли экспорт / автообработка.

import { useStudio } from '@/store/studio'
export { useStudio, toggleStudio, type StudioTool } from '@/store/studio'
import { toast } from 'sonner'
import { analyzeTrack, renderShort, shortFileName, suggestFragments, transcribeShort } from '@/lib/shorts'
import { batchPaths } from '@/lib/saveFile'
import { commit, liveUpdate, useEditor } from '@/store/editor'
import type { Doc, ShortClip } from '@/store/types'

let abort: AbortController | null = null
export const cancelStudio = () => abort?.abort()

export function setShorts(label: string | null, fn: (list: ShortClip[]) => ShortClip[]) {
  const recipe = (d: Doc) => ({ ...d, shorts: fn(d.shorts ?? []) })
  if (label) commit(label, recipe)
  else liveUpdate(recipe)
}

export const updShort = (id: string, patch: Partial<ShortClip>, label: string | null) => setShorts(label, (l) => l.map((x) => (x.id === id ? { ...x, ...patch } : x)))

/** Папка готовых роликов: ~/Movies/JurasCodec/Shorts. */
export async function shortsDir() {
  const { videoDir } = await import('@tauri-apps/api/path')
  return `${await videoDir()}/JurasCodec/Shorts`
}

/** Экспорт роликов в папку Shorts; возвращает пути готовых файлов (пустой список — отменено или ошибка). */
export async function exportShorts(list: ShortClip[], quality: 'medium' | 'high' = 'high'): Promise<string[]> {
  if (!list.length || useStudio.getState().busy) return []
  const { doc, sessionId } = useEditor.getState()
  const { signal } = abort = new AbortController()
  useStudio.setState({ busy: { what: 'Экспорт роликов', p: 0, i: 0, n: list.length } })
  const out: string[] = []
  try {
    const paths = await batchPaths(await shortsDir(), list.map(shortFileName), signal)
    for (let i = 0; i < list.length; i++) {
      signal.throwIfAborted()
      const current = useEditor.getState()
      if (current.sessionId !== sessionId || current.doc !== doc) throw new Error('Проект изменился во время экспорта')
      const x = list[i]
      const path = paths[i]
      useStudio.setState({ busy: { what: `Экспорт «${x.name}»`, p: 0, i, n: list.length } })
      await renderShort(x, path, quality, (p) => useStudio.setState({ busy: { what: `Экспорт «${x.name}»`, p, i, n: list.length } }), signal)
      out.push(path)
    }
    return out
  } catch (err) {
    if (!signal.aborted) toast.error(`Экспорт: ${String(err)}`)
    if (out.length) toast.info(`В папке Shorts сохранено роликов: ${out.length}`)
    return []
  } finally {
    abort = null
    useStudio.setState({ busy: null })
  }
}

/** Показать файл в Finder. */
export async function reveal(path: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('reveal_in_finder', { path }).catch(() => {})
}

export async function scanFragments() {
  if (useStudio.getState().busy) return
  const { doc, sessionId } = useEditor.getState()
  const { signal } = abort = new AbortController()
  const update = (p: number) => useStudio.setState({ busy: { what: 'Поиск фрагментов', p, i: 0, n: 1 } })
  update(0)
  try {
    const list = await suggestFragments(signal, update)
    if (signal.aborted) return
    const current = useEditor.getState()
    if (current.sessionId !== sessionId || current.doc !== doc) throw new Error('Проект изменился во время анализа')
    return list
  } catch (e) {
    if (!signal.aborted) toast.error(`Авто-нарезка: ${String(e)}`)
  } finally {
    abort = null
    useStudio.setState({ busy: null })
  }
}

/** Автообработка роликов: слежение за лицом (в режиме «заполнить») и субтитры из речи. */
export async function autoProcess(ids: string[], what: { frame: boolean; subs: boolean } = { frame: true, subs: true }) {
  if (useStudio.getState().busy) return
  const { signal } = abort = new AbortController()
  const { sessionId } = useEditor.getState()
  let done = 0
  const errors: string[] = []
  try {
    for (let i = 0; i < ids.length; i++) {
      const { doc } = useEditor.getState()
      const c = doc.shorts?.find((x) => x.id === ids[i])
      if (!c) continue
      const stale = () => signal.aborted || sessionId !== useEditor.getState().sessionId || doc !== useEditor.getState().doc
      if (stale()) break
      const step = (label: string, p: number) => useStudio.setState({ busy: { what: `${c.name}: ${label}`, p, i, n: ids.length } })
      const patch: Partial<ShortClip> = {}
      if (what.frame && c.mode === 'fill') {
        step('ищу лицо', 0)
        const track = await analyzeTrack(c, (p) => step('ищу лицо', p * 0.6), signal).catch(e => {
          errors.push(`${c.name} · ${String(e)}`)
          return []
        })
        if (track.length) patch.track = track
      }
      if (stale()) break
      if (what.subs) {
        step('распознаю речь', 0.6)
        const r = await transcribeShort(c, signal).catch(e => {
          errors.push(`${c.name} · ${String(e)}`)
          return null
        })
        if (stale()) break
        if (r?.phrases.length) patch.subs = r.phrases
      }
      if (!Object.keys(patch).length) continue
      updShort(c.id, patch, 'Студия: автообработка')
      done++
    }
    if (errors.length && !signal.aborted) toast.warning(`Ошибок автообработки: ${errors.length}`, { description: errors[0] })
  } finally {
    abort = null
    useStudio.setState({ busy: null })
  }
  return done
}
