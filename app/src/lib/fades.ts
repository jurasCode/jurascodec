import type { FadeCurve, TLEvent, TransitionType } from '@/store/types'

export interface Fades {
  fadeIn: number
  fadeOut: number
  inType: TransitionType
  outType: TransitionType
  inCurve: FadeCurve
  outCurve: FadeCurve
  /** Только перекрытия соседей. Сами TLEvent при этом не меняются. */
  from?: TLEvent
  to?: TLEvent
}

const cache = new WeakMap<TLEvent[], Map<TLEvent, Fades>>()
const EPS = 1e-7

function explicit(e: TLEvent): Fades {
  return {
    fadeIn: Math.max(0, Math.min(e.length, e.fadeIn)),
    fadeOut: Math.max(0, Math.min(e.length, e.fadeOut)),
    inType: e.fadeInType, outType: e.fadeOutType,
    inCurve: e.fadeInCurve ?? 'linear', outCurve: e.fadeOutCurve ?? 'linear',
  }
}

/** Один расчёт на неизменяемый список дорожки. Сравниваем только пересечения. */
function fadeIndex(events: TLEvent[]) {
  const values = new Map<TLEvent, Fades>()
  const ordered = events.filter(e => !e.mute).sort((a,b) => a.start - b.start)
  for (const e of ordered) values.set(e, explicit(e))
  for (let i = 0; i < ordered.length; i++) {
    const a = ordered[i]
    const end = a.start + a.length
    const left = values.get(a)!
    for (let j = i + 1; j < ordered.length && ordered[j].start < end - EPS; j++) {
      const b = ordered[j]
      if (b.trackId !== a.trackId || b.start <= a.start + EPS || b.start + b.length <= end + EPS) continue
      const right = values.get(b)!
      const overlap = end - b.start
      if (!a.manualFadeOut && overlap >= left.fadeOut - EPS) {
        left.fadeOut = overlap
        left.to = b
      }
      if (!b.manualFadeIn && overlap >= right.fadeIn - EPS) {
        right.fadeIn = overlap
        right.from = a
      }
    }
  }
  return values
}

export function effectiveFades(e: TLEvent, events: TLEvent[], auto = true): Fades {
  if (!auto || e.mute || events.length < 2) return explicit(e)
  let values = cache.get(events)
  if (!values) {
    values = fadeIndex(events)
    cache.set(events, values)
  }
  return values.get(e) ?? explicit(e)
}

/** При source-over входящий клип уже скрывает уходящий. Два независимых
 * полупрозрачных слоя в середине перехода дают провал яркости на 25%.
 * Для обычного растворения делим вес верхнего кадра на сумму весов. */
export function videoFade(e: TLEvent, events: TLEvent[], auto: boolean, t: number): [number, TransitionType] {
  const f = effectiveFades(e, events, auto)
  const base = fadeProgress(e, f, t)
  if (base[1] !== 'fade' || !(f.from || f.to)) return base
  if (f.to && t >= f.to.start && f.outType === 'fade' && f.to.fadeInType === 'fade') {
    const right = effectiveFades(f.to, events, auto)
    if (right.from === e) {
      // Самостоятельный вход этого клипа остаётся в силе даже при тройном наложении.
      return fadeProgress(e, { ...f, fadeOut: 0 }, t)
    }
  }
  if (f.from && t < e.start + f.fadeIn && f.inType === 'fade' && f.from.fadeOutType === 'fade') {
    const left = effectiveFades(f.from, events, auto)
    if (left.to === e) {
      const part = (t - e.start) / f.fadeIn
      const a = curve(1 - part, left.outCurve)
      const b = curve(part, f.inCurve)
      return [Math.min(fadeProgress(e, { ...f, fadeIn: 0 }, t)[0], b / Math.max(1e-9, a + b)), 'fade']
    }
  }
  return base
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

/** Тот же коэффициент и закон усиления, что у огибающих на шкале. */
export function fadePath(c:FadeCurve,audio:boolean,out:boolean,start:number,len:number,h:number) {
  const count=Math.max(8,Math.min(100,Math.ceil(len/3)))
  const pts:string[]=[]
  for(let i=0;i<=count;i++){
    const k=i/count
    const f=curve(out?1-k:k,c)
    const v=audio ? Math.sin(f*Math.PI/2) : f
    pts.push((start+k*len).toFixed(2)+','+(h-1-v*(h-2)).toFixed(2))
  }
  return 'M'+pts.join(' L')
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
