import type { FadeCurve, TLEvent, TransitionType } from '@/store/types'

export interface Fades {
  fadeIn: number
  fadeOut: number
  inType: TransitionType
  outType: TransitionType
  inCurve: FadeCurve
  outCurve: FadeCurve
}

/**
 * Итоговые длины фейдов события: явно заданные + автоматический кроссфейд
 * при наложении на соседнее событие той же дорожки.
 */
export function effectiveFades(e: TLEvent, trackEvents: TLEvent[], auto = true): Fades {
  let fadeIn = e.fadeIn
  let fadeOut = e.fadeOut
  if (auto) {
    const end = e.start + e.length
    for (const o of trackEvents) {
      if (o.id === e.id) continue
      const oEnd = o.start + o.length
      // o начинается раньше и заходит на начало e
      if (o.start < e.start && oEnd > e.start && oEnd < end) fadeIn = Math.max(fadeIn, oEnd - e.start)
      // o начинается внутри e и продолжается после его конца
      if (o.start > e.start && o.start < end && oEnd > end) fadeOut = Math.max(fadeOut, end - o.start)
    }
  }
  return { fadeIn, fadeOut, inType: e.fadeInType, outType: e.fadeOutType, inCurve: e.fadeInCurve ?? 'linear', outCurve: e.fadeOutCurve ?? 'linear' }
}

export const FADE_CURVES: { id: FadeCurve; label: string }[] = [
  { id: 'linear', label: 'Линейная' },
  { id: 'smooth', label: 'Плавная' },
  { id: 'fast', label: 'Быстрая' },
  { id: 'slow', label: 'Медленная' },
  { id: 'sharp', label: 'Резкая' },
]

/** Форма кривой фейда: x 0..1 → уровень 0..1. */
export function curve(x: number, c: FadeCurve = 'linear') {
  const v = Math.min(1, Math.max(0, x))
  switch (c) {
    case 'linear':
      return v
    case 'fast':
      return 1 - (1 - v) * (1 - v)
    case 'slow':
      return v * v
    case 'sharp':
      return v < 0.5 ? 4 * v * v * v : 1 - Math.pow(-2 * v + 2, 3) / 2
    case 'smooth':
      return v * v * (3 - 2 * v)
    default:
      return v
  }
}

/** Прогресс появления/исчезновения 0..1 в момент t. Возвращает [прогресс, тип перехода]. */
export function fadeProgress(e: TLEvent, f: Fades, t: number): [number, TransitionType] {
  const local = t - e.start
  const rem = e.start + e.length - t
  let p = 1
  let type: TransitionType = 'fade'
  if (f.fadeIn > 0 && local < f.fadeIn) {
    p = curve(Math.max(0, local / f.fadeIn), f.inCurve)
    type = f.inType
  }
  if (f.fadeOut > 0 && rem < f.fadeOut) {
    const po = curve(Math.max(0, rem / f.fadeOut), f.outCurve)
    if (po < p) {
      p = po
      type = f.outType
    }
  }
  return [p, type]
}
