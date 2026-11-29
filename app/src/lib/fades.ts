import type { TLEvent, TransitionType } from '@/store/types'

export interface Fades {
  fadeIn: number
  fadeOut: number
  inType: TransitionType
  outType: TransitionType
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
  return { fadeIn, fadeOut, inType: e.fadeInType, outType: e.fadeOutType }
}

/** Прогресс появления/исчезновения 0..1 в момент t. Возвращает [прогресс, тип перехода]. */
export function fadeProgress(e: TLEvent, f: Fades, t: number): [number, TransitionType] {
  const local = t - e.start
  const rem = e.start + e.length - t
  let p = 1
  let type: TransitionType = 'fade'
  if (f.fadeIn > 0 && local < f.fadeIn) {
    p = Math.max(0, local / f.fadeIn)
    type = f.inType
  }
  if (f.fadeOut > 0 && rem < f.fadeOut) {
    const po = Math.max(0, rem / f.fadeOut)
    if (po < p) {
      p = po
      type = f.outType
    }
  }
  return [p, type]
}
