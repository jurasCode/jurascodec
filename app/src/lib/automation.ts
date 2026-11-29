import type { EnvPoint, Keyframe, Motion } from '@/store/types'

export const IDENTITY: Motion = { x: 0, y: 0, scale: 1, rotation: 0 }

/** Значение огибающей в момент t (линейная интерполяция, за краями — крайние точки). */
export function envAt(env: EnvPoint[] | null | undefined, t: number, fallback: number) {
  if (!env?.length) return fallback
  if (t <= env[0].t) return env[0].v
  for (let i = 1; i < env.length; i++) {
    const a = env[i - 1]
    const b = env[i]
    if (t <= b.t) return b.t === a.t ? b.v : a.v + ((b.v - a.v) * (t - a.t)) / (b.t - a.t)
  }
  return env[env.length - 1].v
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * k

/** Трансформация Pan/Crop в локальный момент t. */
export function motionAt(kfs: Keyframe[] | undefined, t: number): Motion {
  if (!kfs?.length) return IDENTITY
  if (t <= kfs[0].t) return kfs[0]
  for (let i = 1; i < kfs.length; i++) {
    const a = kfs[i - 1]
    const b = kfs[i]
    if (t <= b.t) {
      const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t)
      // сглаживание ease-in-out между ключами
      const s = k * k * (3 - 2 * k)
      return {
        x: lerp(a.x, b.x, s),
        y: lerp(a.y, b.y, s),
        scale: lerp(a.scale, b.scale, s),
        rotation: lerp(a.rotation, b.rotation, s),
        cropL: lerp(a.cropL ?? 0, b.cropL ?? 0, s),
        cropT: lerp(a.cropT ?? 0, b.cropT ?? 0, s),
        cropR: lerp(a.cropR ?? 0, b.cropR ?? 0, s),
        cropB: lerp(a.cropB ?? 0, b.cropB ?? 0, s),
      }
    }
  }
  return kfs[kfs.length - 1]
}

export const isIdentity = (m: Motion) => m.x === 0 && m.y === 0 && m.scale === 1 && m.rotation === 0

/** Вставить или заменить точку огибающей, сохранив сортировку. */
export function upsertPoint<T extends { t: number }>(list: T[], p: T, eps = 1e-4): T[] {
  const out = list.filter((x) => Math.abs(x.t - p.t) > eps)
  out.push(p)
  return out.sort((a, b) => a.t - b.t)
}
