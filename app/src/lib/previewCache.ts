// Кэш превью (как RAM-превью): кадры выделенного диапазона заранее рендерятся в память в размере превью,
// и сложные места (много слоёв, эффекты, 4K) воспроизводятся плавно. Любая правка проекта сбрасывает кэш.

import { toast } from 'sonner'
import { useEditor, projectEnd } from '@/store/editor'
import type { EditorState } from '@/store/editor'

/** Лимит памяти кэша: 1/16 памяти Mac (8 ГБ → 512 МБ, 16 ГБ → 1 ГБ), от 256 МБ до 2 ГБ. */
let budget = 512 * 1024 * 1024
void import('@tauri-apps/api/core')
  .then(({ invoke }) => invoke<number>('system_memory'))
  .then((m) => (budget = Math.min(2048, Math.max(256, m / 16 / 1048576)) * 1048576))
  .catch(() => {})
/** Ширина кадра кэша: превью редко шире, а память растёт квадратично. */
const MAX_W = 960

export interface CacheInfo {
  start: number
  end: number // до какого времени кадры уже готовы
  target: number // до какого времени строится
  building: boolean
}

let frames: (ImageBitmap | undefined)[] = []
let fps = 30
let start = 0
let key: unknown[] = []
let abort: AbortController | null = null

/** Что влияет на картинку: правка, проект, набор и состояние медиа (не прогресс прокси). */
const keyOf = (s: EditorState) => [s.doc, s.project, s.autoCrossfade, s.media.map((m) => `${m.id}:${m.status}:${m.url}`).join('|')]
const sameKey = (s: EditorState) => {
  const k = keyOf(s)
  return k.length === key.length && k.every((v, i) => v === key[i])
}

function set(info: CacheInfo | null) {
  useEditor.setState({ previewCache: info })
}

/** Сбросить кэш (и остановить построение). */
export function clearPreviewCache() {
  abort?.abort()
  abort = null
  for (const f of frames) f?.close()
  frames = []
  set(null)
}

/** Кадр из кэша для момента t, если он готов и проект с тех пор не менялся. */
export function cachedFrame(t: number): ImageBitmap | null {
  if (!frames.length) return null
  const i = Math.floor((t - start) * fps + 1e-6)
  const f = frames[i]
  if (!f) return null
  if (!sameKey(useEditor.getState())) {
    clearPreviewCache()
    return null
  }
  return f
}

/** Построить кэш: диапазон — выделение времени, иначе от курсора столько, сколько вмещает память. Shift+B. */
export async function buildPreviewCache() {
  if (abort) {
    clearPreviewCache()
    toast.info('Построение кэша превью остановлено')
    return
  }
  clearPreviewCache()
  const s = useEditor.getState()
  const { project } = s
  const W = Math.min(MAX_W, project.width) & ~1
  const H = Math.max(2, Math.round((W * project.height) / project.width) & ~1)
  const maxFrames = Math.max(30, Math.floor(budget / (W * H * 4)))
  fps = project.fps
  const end0 = projectEnd()
  start = s.timeSel ? s.timeSel.start : Math.min(s.cursor, Math.max(0, end0 - 1 / fps))
  const want = s.timeSel ? s.timeSel.end : end0
  const total = Math.min(maxFrames, Math.max(0, Math.ceil((want - start) * fps)))
  if (total <= 0) return toast.info('Нечего кэшировать: таймлайн пуст')
  const target = start + total / fps
  if (want - target > 0.5 / fps) toast.info(`В память помещается ${(total / fps).toFixed(1)} с — кэш построится до ${target.toFixed(1)} с`)
  key = keyOf(s)
  const ac = new AbortController()
  abort = ac
  set({ start, end: start, target, building: true })
  let sources: Awaited<ReturnType<typeof import('@/engine/export').openFrameSources>> | undefined
  try {
    const { openFrameSources, renderFrame } = await import('@/engine/export')
    if (ac.signal.aborted) return
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    sources = await openFrameSources(start, target, true)
    for (let i = 0; i < total; i++) {
      if (ac.signal.aborted) return
      if (!sameKey(useEditor.getState())) {
        clearPreviewCache()
        toast.info('Проект изменён — кэш превью сброшен')
        return
      }
      const t = start + i / fps
      await renderFrame(canvas, sources, t, W, H)
      if (ac.signal.aborted) return
      const bitmap = await createImageBitmap(canvas)
      if (ac.signal.aborted) return bitmap.close()
      frames[i] = bitmap
      // во время построения отдаём управление интерфейсу и обновляем полосу реже
      if (i % 5 === 4 || i === total - 1) {
        set({ start, end: start + (i + 1) / fps, target, building: true })
        await new Promise((r) => setTimeout(r, 0))
      }
    }
    if (ac.signal.aborted) return
    set({ start, end: target, target, building: false })
    toast.success(`Кэш превью готов: ${(total / fps).toFixed(1)} с, ${total} кадров`)
  } catch (e) {
    if (ac.signal.aborted) return
    clearPreviewCache()
    toast.error(`Кэш превью: ${(e as Error).message}`)
  } finally {
    if (sources) for (const f of sources.values()) f.close()
    if (abort === ac) abort = null
  }
}

/** Сбрасывать кэш сразу при правке (а не при первом обращении), чтобы полоса на линейке гасла. */
export function startPreviewCacheWatch() {
  useEditor.subscribe((s, p) => {
    if (!frames.length && !abort) return
    if (s.autoCrossfade !== p.autoCrossfade || s.doc !== p.doc || s.project !== p.project || s.media !== p.media) if (!sameKey(s)) clearPreviewCache()
  })
}
