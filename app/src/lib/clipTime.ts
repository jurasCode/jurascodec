import type { EnvPoint, TLEvent } from '@/store/types'

/** Скорость события (по умолчанию 1). Время исходника = offset + (t − start) × rate. */
export const rateOf = (e: { rate?: number }) => e.rate ?? 1

/** Множитель кривой скорости в момент local (линейно между точками). */
export function speedAt(e: { speedEnv?: EnvPoint[] }, local: number) {
  const env = e.speedEnv
  if (!env?.length) return 1
  if (local <= env[0].t) return env[0].v
  for (let i = 1; i < env.length; i++) if (local <= env[i].t) {
    const a = env[i - 1]
    const b = env[i]
    return b.t === a.t ? b.v : a.v + ((b.v - a.v) * (local - a.t)) / (b.t - a.t)
  }
  return env[env.length - 1].v
}

/** Сколько секунд исходника (без общей скорости) проходит за первые local секунд события: интеграл кривой скорости. */
export function speedIntegral(e: { speedEnv?: EnvPoint[] }, local: number) {
  const env = e.speedEnv
  if (!env?.length) return local
  let acc = 0
  let t = 0
  let v = speedAt(e, 0)
  for (const p of env) {
    if (p.t <= 0) continue
    if (p.t >= local) break
    acc += ((v + p.v) / 2) * (p.t - t) // трапеция: между точками кривая линейная
    t = p.t
    v = p.v
  }
  return acc + ((v + speedAt(e, local)) / 2) * (local - t)
}

/** Время в исходнике для момента local внутри события: общая скорость, кривая скорости, реверс. */
export function srcTime(e: Pick<TLEvent, 'offset' | 'length' | 'rate' | 'reverse' | 'speedEnv'>, local: number) {
  const l = Math.max(0, Math.min(e.length, local))
  const used = speedIntegral(e, l)
  const u = e.reverse ? speedIntegral(e, e.length) - used : used
  return e.offset + u * rateOf(e)
}

/** Сколько исходника занимает событие целиком (с) — для границ чтения файла. */
export const srcSpan = (e: Pick<TLEvent, 'length' | 'rate' | 'speedEnv'>) => speedIntegral(e, e.length) * rateOf(e)

/** Запас исходника для перетаскивания края события, в секундах таймлайна. */
export function extension(e: TLEvent, edge: 'start' | 'end', limit: number) {
  if (!Number.isFinite(limit)) return Infinity
  const left = edge === 'start'
  const available = left !== !!e.reverse ? e.offset : limit - e.offset - srcSpan(e)
  return Math.max(0, available) / (rateOf(e) * speedAt(e, left ? 0 : e.length))
}

/** Оставить интервал [start, end) без смещения содержимого. За краями скорость постоянна. */
export function sliceEvent(e: TLEvent, start: number, end: number): TLEvent {
  const a = start - e.start
  const b = end - e.start
  const length = end - start
  // offset — нижняя граница исходника, при реверсе её задаёт правый край.
  const shift = e.reverse ? speedIntegral(e, e.length) - speedIntegral(e, b) : speedIntegral(e, a)
  const out = {
    ...e, start, length,
    offset: e.offset + rateOf(e) * shift,
    fadeIn: Math.min(length, e.fadeIn),
    fadeOut: Math.min(length, e.fadeOut),
  }
  if (e.speedEnv?.length) {
    out.speedEnv = [
      { t: 0, v: speedAt(e, a) },
      ...e.speedEnv.filter((p) => p.t > a && p.t < b).map((p) => ({ ...p, t: p.t - a })),
      { t: length, v: speedAt(e, b) },
    ]
  }
  if (a) {
    // Ключи за краем оставляем для корректной интерполяции между ними.
    if (e.panCrop) out.panCrop = e.panCrop.map((k) => ({ ...k, t: k.t - a }))
    if (e.fx.some((f) => f.keys?.length)) out.fx = e.fx.map((f) => f.keys ? { ...f, keys: f.keys.map((k) => ({ ...k, t: k.t - a })) } : f)
  }
  return out
}

/** Обратная функция srcTime. За видимым окном продолжаем скорость края.
 * Точки скорости строго положительны, поэтому интеграл монотонен. */
export function localForSource(e:Pick<TLEvent,'offset'|'length'|'rate'|'reverse'|'speedEnv'>, t:number) {
  const full = speedIntegral(e,e.length)
  const from = (t-e.offset)/rateOf(e)
  const used = e.reverse ? full-from : from
  if(!e.speedEnv?.length)return used
  if(used<=0)return used/speedAt(e,0)
  if(used>=full)return e.length+(used-full)/speedAt(e,e.length)
  let a=0,b=e.length
  for(let i=0;i<48;i++){
    const m=(a+b)/2
    if(speedIntegral(e,m)<used)a=m
    else b=m
  }
  return (a+b)/2
}
