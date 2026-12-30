// Стабилизация: кодировщик (Apple Vision) находит дрожание камеры, программа сглаживает траекторию
// и записывает обратный сдвиг в Pan/Crop события с увеличением, скрывающим края кадра.
import { toast } from 'sonner'
import { mediaById, rateOf, updateEvents, useEditor } from '@/store/editor'
import type { Keyframe } from '@/store/types'

/** Скользящее среднее с окном ±half отсчётов (края — по доступным отсчётам). */
export function smoothPath(v: number[], half: number): number[] {
  const out = new Array(v.length)
  for (let i = 0; i < v.length; i++) {
    let s = 0
    let n = 0
    for (let j = Math.max(0, i - half); j <= Math.min(v.length - 1, i + half); j++) {
      s += v[j]
      n++
    }
    out[i] = s / n
  }
  return out
}

/**
 * Ключи Pan/Crop из траектории камеры: сдвиг каждого кадра к сглаженной траектории (в долях кадра проекта)
 * и общий масштаб, который прячет края. strength — 0..1 (1 — максимальное сглаживание, окно ±1 с).
 */
export function stabilizationKeys(
  data: { w: number; h: number; t: number[]; x: number[]; y: number[] },
  ev: { offset: number; rate: number },
  frame: { W: number; H: number },
  strength = 1,
  maxZoom = 1.2,
): Keyframe[] {
  const n = data.t.length
  if (n < 3) return []
  const fps = (n - 1) / Math.max(1e-6, data.t[n - 1] - data.t[0])
  const half = Math.max(1, Math.round(fps * strength))
  const sx = smoothPath(data.x, half)
  const sy = smoothPath(data.y, half)
  // пиксели файла → доли кадра проекта (кадр вписан целиком)
  const k = Math.min(frame.W / data.w, frame.H / data.h)
  let cx = data.x.map((x, i) => ((sx[i] - x) * k) / frame.W)
  let cy = data.y.map((y, i) => ((sy[i] - y) * k) / frame.H)
  // увеличение, чтобы сдвинутая картинка закрывала кадр; если нужно больше предела — сдвиг ослабляется
  const need = 1 + 2 * Math.max(...cx.map(Math.abs), ...cy.map(Math.abs))
  const scale = Math.min(maxZoom, need)
  if (need > maxZoom) {
    const f = (maxZoom - 1) / (need - 1)
    cx = cx.map((v) => v * f)
    cy = cy.map((v) => v * f)
  }
  return data.t.map((st, i) => {
    const key: Keyframe = { t: Math.max(0, (st - ev.offset) / ev.rate), x: cx[i], y: cy[i] }
    if (i === 0) key.scale = scale
    return key
  })
}

/** Стабилизировать выделенное видеособытие. */
export async function stabilizeSelected() {
  const s = useEditor.getState()
  const e = s.doc.events.find((x) => s.selectedIds.includes(x.id) && x.kind === 'video')
  const m = mediaById(e?.mediaId ?? null)
  if (!e || m?.kind !== 'video' || !m.path) return toast.info('Выделите видеособытие из файла')
  if (e.reverse || e.speedEnv?.length) return toast.info('Стабилизируйте клип до применения реверса и кривой скорости')
  const { invoke } = await import('@tauri-apps/api/core')
  const pr = await invoke<[number, number, boolean, number[], boolean]>('jc_probe', { path: m.path }).catch(() => null)
  if (pr && !(pr[3][0] === 1 && pr[3][3] === 1)) return toast.info('Стабилизация повёрнутого видео с телефона пока не поддерживается')
  const t = toast.loading('Анализ дрожания камеры…')
  try {
    const raw = await invoke<string>('jc_stabilize', { path: m.path, from: e.offset, dur: e.length * rateOf(e) })
    const data = JSON.parse(raw) as { w: number; h: number; t: number[]; x: number[]; y: number[] }
    const keys = stabilizationKeys(data, { offset: e.offset, rate: rateOf(e) }, { W: s.project.width, H: s.project.height })
    toast.dismiss(t)
    const current = useEditor.getState()
    if (s.sessionId !== current.sessionId || !current.doc.events.includes(e) || s.project !== current.project || mediaById(e.mediaId)?.path !== m.path) {
      return toast.info('Проект или клип изменился. Запустите стабилизацию ещё раз.')
    }
    if (!keys.length) return toast.error('Слишком короткий клип для стабилизации')
    // положение и масштаб Pan/Crop заменяются стабилизацией; поворот, обрезка и маска сохраняются
    updateEvents(
      [e.id],
      (x) => {
        const rest = (x.panCrop ?? [])
          .map((k) => {
            const c: Keyframe = { ...k }
            delete c.x
            delete c.y
            delete c.scale
            return c
          })
          .filter((k) => Object.keys(k).length > 1)
        const merged = [...rest, ...keys].sort((a, b) => a.t - b.t)
        return { ...x, panCrop: merged }
      },
      'Стабилизация',
    )
    toast.success(`Стабилизировано: ${keys.length} кадров, увеличение ${Math.round((keys[0].scale ?? 1) * 100)}%`)
  } catch (err) {
    toast.dismiss(t)
    toast.error(`Стабилизация: ${String(err)}`)
  }
}
