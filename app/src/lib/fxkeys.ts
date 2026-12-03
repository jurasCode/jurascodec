// Ключевые кадры эффектов: значение эффекта в момент времени внутри события.
import type { Fx, FxKey } from '@/store/types'

const smooth = (k: number) => k * k * (3 - 2 * k) // плавный разгон и торможение между ключами, как у Pan/Crop

/** Эффект в локальный момент t: сила и числовые параметры — по ключам, строки — от предыдущего ключа. */
export function fxAt(f: Fx, t: number): Fx {
  const k = f.keys
  if (!k?.length) return f
  if (t <= k[0].t) return { ...f, amount: k[0].amount, params: { ...f.params, ...k[0].params } }
  const last = k[k.length - 1]
  if (t >= last.t) return { ...f, amount: last.amount, params: { ...f.params, ...last.params } }
  let i = 0
  while (i < k.length - 2 && t > k[i + 1].t) i++
  const a = k[i]
  const b = k[i + 1]
  const s = smooth(b.t === a.t ? 1 : (t - a.t) / (b.t - a.t))
  const params: Record<string, number | string> = { ...f.params, ...a.params }
  for (const [key, bv] of Object.entries(b.params ?? {})) {
    const av = params[key]
    params[key] = typeof av === 'number' && typeof bv === 'number' ? av + (bv - av) * s : av ?? bv
  }
  return { ...f, amount: a.amount + (b.amount - a.amount) * s, params }
}

export const fxListAt = (fx: Fx[], t: number) => (fx.some((f) => f.keys?.length) ? fx.map((f) => fxAt(f, t)) : fx)
export const hasFxKeys = (fx: Fx[]) => fx.some((f) => (f.keys?.length ?? 0) > 0)

/**
 * Изменить значение эффекта. Без ключей — меняется сам эффект; с ключами — ключ в позиции курсора
 * (создаётся, если его нет: в нём сохраняется текущее состояние плюс изменение).
 */
export function setFxValue(f: Fx, t: number, patch: { amount?: number; params?: Record<string, number | string> }, eps: number): Fx {
  if (!f.keys?.length) return { ...f, ...(patch.amount !== undefined ? { amount: patch.amount } : {}), params: { ...f.params, ...patch.params } }
  const cur = fxAt(f, t)
  const at = f.keys.findIndex((k) => Math.abs(k.t - t) < eps)
  const key: FxKey = {
    t: at >= 0 ? f.keys[at].t : t,
    amount: patch.amount ?? cur.amount,
    params: { ...cur.params, ...patch.params },
  }
  const keys = at >= 0 ? f.keys.map((k, i) => (i === at ? key : k)) : [...f.keys, key].sort((a, b) => a.t - b.t)
  return { ...f, keys }
}

/** Поставить ключ в момент t с текущим значением (первый ключ — ещё и в начале события, чтобы получилась анимация). */
export function addFxKey(f: Fx, t: number, eps: number): Fx {
  const cur = fxAt(f, t)
  const mk = (tt: number): FxKey => ({ t: tt, amount: cur.amount, params: { ...cur.params } })
  if (!f.keys?.length) return { ...f, keys: t > eps ? [mk(0), mk(t)] : [mk(0)] }
  if (f.keys.some((k) => Math.abs(k.t - t) < eps)) return f
  return { ...f, keys: [...f.keys, mk(t)].sort((a, b) => a.t - b.t) }
}

/** Удалить ключ в момент t; без ключей эффект остаётся со значением, которое было под курсором. */
export function removeFxKey(f: Fx, t: number, eps: number): Fx {
  if (!f.keys?.length) return f
  const keys = f.keys.filter((k) => Math.abs(k.t - t) >= eps)
  if (keys.length) return { ...f, keys }
  const cur = fxAt(f, t)
  return { ...f, amount: cur.amount, params: cur.params, keys: undefined }
}
