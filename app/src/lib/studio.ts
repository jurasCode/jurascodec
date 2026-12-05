// Общее состояние окна «Студия Shorts»: открыто ли, какой ролик выбран, идёт ли экспорт / автообработка.

import { create } from 'zustand'
import { toast } from 'sonner'
import { analyzeTrack, renderShort, shortFileName, transcribeShort } from '@/lib/shorts'
import { commit, liveUpdate, useEditor } from '@/store/editor'
import type { Doc, ShortClip } from '@/store/types'

export type StudioTool = 'frame' | 'text' | 'ad' | 'pub'

interface StudioState {
  open: boolean
  sel: string | null
  tool: StudioTool
  /** экспорт или автообработка: что делается, прогресс 0..1, номер из скольких */
  busy: { what: string; p: number; i: number; n: number } | null
}

export const useStudio = create<StudioState>(() => ({ open: false, sel: null, tool: 'frame', busy: null }))
export const toggleStudio = () => useStudio.setState((s) => ({ open: !s.open }))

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
  const dir = await shortsDir()
  abort = new AbortController()
  const out: string[] = []
  try {
    for (let i = 0; i < list.length; i++) {
      const x = list[i]
      const path = `${dir}/${shortFileName(x)}`
      useStudio.setState({ busy: { what: `Экспорт «${x.name}»`, p: 0, i, n: list.length } })
      await renderShort(x, path, quality, (p) => useStudio.setState({ busy: { what: `Экспорт «${x.name}»`, p, i, n: list.length } }), abort.signal)
      out.push(path)
    }
    return out
  } catch (err) {
    if (!abort.signal.aborted) toast.error(`Экспорт: ${String(err)}`)
    return []
  } finally {
    useStudio.setState({ busy: null })
    abort = null
  }
}

/** Показать файл в Finder. */
export async function reveal(path: string) {
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('reveal_in_finder', { path }).catch(() => {})
}

/** Автообработка роликов: слежение за лицом (в режиме «заполнить») и субтитры из речи. */
export async function autoProcess(ids: string[], what: { frame: boolean; subs: boolean } = { frame: true, subs: true }) {
  if (useStudio.getState().busy) return
  abort = new AbortController()
  let done = 0
  try {
    for (let i = 0; i < ids.length; i++) {
      const c = (useEditor.getState().doc.shorts ?? []).find((x) => x.id === ids[i])
      if (!c) continue
      const step = (label: string, p: number) => useStudio.setState({ busy: { what: `${c.name}: ${label}`, p, i, n: ids.length } })
      const patch: Partial<ShortClip> = {}
      if (what.frame && c.mode === 'fill') {
        step('ищу лицо', 0)
        const track = await analyzeTrack(c, (p) => step('ищу лицо', p * 0.6)).catch(() => [])
        if (track.length) patch.track = track
      }
      if (abort.signal.aborted) break
      if (what.subs) {
        step('распознаю речь', 0.6)
        const r = await transcribeShort(c, abort.signal).catch(() => null)
        if (r?.phrases.length) patch.subs = r.phrases
      }
      if (Object.keys(patch).length) updShort(c.id, patch, 'Студия: автообработка')
      done++
    }
  } finally {
    useStudio.setState({ busy: null })
    abort = null
  }
  return done
}
