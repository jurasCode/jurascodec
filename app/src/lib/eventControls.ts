import type { TLEvent } from '@/store/types'
import { quantize } from './time'

export type ControlMode = 'level' | 'fade-in' | 'fade-out'
export const HEADER_H = (height: number) => height < 54 ? 16 : 20

export const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x))

/** Нижние 3/4 шкалы — ослабление с точной настройкой тихого сигнала,
 * верхняя четверть — усиление от 0 до +18 дБ. Видеошкала линейная. */
export function levelPosition(level: number, audio: boolean) {
  if (!audio) return clamp(level, 0, 1)
  return level > 1 ? .75 + Math.log2(Math.min(8, level)) / 12 : .75 * Math.sqrt(Math.max(0, level))
}

export function levelAt(position: number, audio: boolean) {
  const pos = clamp(position, 0, 1)
  if (!audio) return pos
  return pos > .75 ? 2 ** (12 * (pos - .75)) : (pos / .75) ** 2
}

export function levelText(level: number, audio: boolean) {
  if (!audio) return Math.round(100 * level) + '%'
  if (level <= 0) return '−∞ дБ'
  const value = Number((20 * Math.log10(level)).toFixed(1))
  return (value > 0 ? '+' : '') + value.toFixed(1).replace('.', ',') + ' дБ'
}

export function handlePositions(w: number, fi: number, fo: number) {
  const a = clamp(fi, 10, w - 10)
  const b = clamp(w - fo, 10, w - 10)
  if (Math.abs(b - a) >= 19) return [a, b]
  const mid = clamp((a + b) / 2, 20, w - 20)
  return [mid - 10, mid + 10]
}

export function changeControl(e: TLEvent, mode: ControlMode, value: number, reset = false): TLEvent {
  if (mode === 'level') return { ...e, level: reset ? 1 : clamp(value, 0, e.kind === 'audio' ? 8 : 1) }
  const fade = reset ? 0 : clamp(value, 0, e.length)
  return mode === 'fade-in'
    ? { ...e, fadeIn: fade, manualFadeIn: !reset }
    : { ...e, fadeOut: fade, manualFadeOut: !reset }
}

export function nudgeControl(e: TLEvent, mode: ControlMode, initial: number, step: number, fps: number) {
  if (mode !== 'level') return changeControl(e, mode, quantize(initial + step / fps, fps))
  if (e.kind === 'video') return changeControl(e, mode, initial + step / 100)
  const min = .001
  return changeControl(e, mode, initial <= min && step < 0 ? 0 : Math.max(initial || min, min) * 10 ** (step / 40))
}

/** Двоичный поиск ближайшей миниатюры в отсортированном массиве. */
export function nearestThumb<T extends {t: number}>(thumbs: T[], t: number) {
  let lo = 0, hi = thumbs.length - 1
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (thumbs[mid].t < t) lo = mid + 1
    else hi = mid
  }
  return lo && t - thumbs[lo - 1].t <= thumbs[lo].t - t ? thumbs[lo - 1] : thumbs[lo]
}
