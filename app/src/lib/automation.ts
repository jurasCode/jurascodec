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

/** Группы параметров Pan/Crop — у каждой своя дорожка ключевых кадров. */
export const PC_GROUPS = {
  pos: { label: 'Положение', fields: ['x', 'y'] },
  scale: { label: 'Масштаб', fields: ['scale'] },
  rot: { label: 'Поворот', fields: ['rotation'] },
  crop: { label: 'Обрезка', fields: ['cropL', 'cropT', 'cropR', 'cropB'] },
  mask: { label: 'Маска', fields: ['mask', 'maskInvert', 'maskX', 'maskY', 'maskW', 'maskH', 'maskFeather'] },
} as const satisfies Record<string, { label: string; fields: readonly (keyof Motion)[] }>
export type PcGroup = keyof typeof PC_GROUPS

export const PC_DEFAULTS: Required<Motion> = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  cropL: 0,
  cropT: 0,
  cropR: 0,
  cropB: 0,
  mask: 'none',
  maskInvert: false,
  maskX: 0.5,
  maskY: 0.5,
  maskW: 0.6,
  maskH: 0.6,
  maskFeather: 0,
}

export const groupOf = (k: keyof Motion): PcGroup =>
  (Object.keys(PC_GROUPS) as PcGroup[]).find((g) => (PC_GROUPS[g].fields as readonly string[]).includes(k))!

/** Есть ли в ключе поля группы. */
export const keyHas = (k: Keyframe, g: PcGroup) => PC_GROUPS[g].fields.some((f) => k[f] !== undefined)

/** Значение одного поля в момент t: интерполяция только между ключами, где это поле задано. */
function fieldAt(kfs: Keyframe[], f: keyof Motion, t: number): unknown {
  let a: Keyframe | undefined
  let b: Keyframe | undefined
  for (const k of kfs) {
    if (k[f] === undefined) continue
    if (k.t <= t) a = k
    else {
      b = k
      break
    }
  }
  const d = PC_DEFAULTS[f]
  if (!a && !b) return d
  if (!a) return b![f]
  if (!b || typeof d !== 'number') return a[f]
  const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t)
  const s = k * k * (3 - 2 * k) // сглаживание ease-in-out между ключами
  return lerp(a[f] as number, b[f] as number, s)
}

/** Трансформация Pan/Crop в локальный момент t (каждый параметр — по своим ключам). */
export function motionAt(kfs: Keyframe[] | undefined, t: number): Motion {
  if (!kfs?.length) return IDENTITY
  const out = {} as Record<string, unknown>
  for (const f of Object.keys(PC_DEFAULTS) as (keyof Motion)[]) out[f] = fieldAt(kfs, f, t)
  return out as unknown as Motion
}

/** Записать значения группы в ключ в момент t (существующий ключ рядом дополняется). */
export function setGroupKey(kfs: Keyframe[], t: number, fields: Partial<Motion>, eps: number): Keyframe[] {
  const i = kfs.findIndex((k) => Math.abs(k.t - t) < eps)
  if (i >= 0) return kfs.map((k, j) => (j === i ? { ...k, ...fields } : k))
  return [...kfs, { t, ...fields }].sort((a, b) => a.t - b.t)
}

/** Убрать поля группы из ключа в момент t; пустой ключ удаляется. */
export function removeGroupKey(kfs: Keyframe[], t: number, g: PcGroup, eps: number): Keyframe[] {
  return kfs
    .map((k) => {
      if (Math.abs(k.t - t) >= eps) return k
      const c: Keyframe = { ...k }
      for (const f of PC_GROUPS[g].fields) delete c[f]
      return c
    })
    .filter((k) => Object.keys(k).length > 1)
}

/** Перенести ключи группы со времени from на время to (перетаскивание ромба). */
export function moveGroupKey(kfs: Keyframe[], from: number, to: number, g: PcGroup, eps: number): Keyframe[] {
  const src = kfs.find((k) => Math.abs(k.t - from) < eps)
  if (!src) return kfs
  const vals: Partial<Motion> = {}
  for (const f of PC_GROUPS[g].fields) if (src[f] !== undefined) (vals as Record<string, unknown>)[f] = src[f]
  return setGroupKey(removeGroupKey(kfs, from, g, eps), to, vals, eps)
}

export const isIdentity = (m: Motion) => m.x === 0 && m.y === 0 && m.scale === 1 && m.rotation === 0

export const hasMask = (m: Motion) => !!m.mask && m.mask !== 'none'

/** Вставить или заменить точку огибающей, сохранив сортировку. */
export function upsertPoint<T extends { t: number }>(list: T[], p: T, eps = 1e-4): T[] {
  const out = list.filter((x) => Math.abs(x.t - p.t) > eps)
  out.push(p)
  return out.sort((a, b) => a.t - b.t)
}
