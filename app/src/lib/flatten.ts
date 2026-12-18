// Развёртка проекта для воспроизведения и рендера: вложенные таймлайны раскрываются в обычные события
// на виртуальных дорожках, а в режиме мультикамеры добавляется сетка всех ракурсов.
// Таймлайн и правка работают с исходным документом; плеер, экспорт и сведение звука — с развёрнутым.

import { rateOf, sliceEvent } from '@/lib/clipTime'
import { isIdentity, motionAt } from '@/lib/automation'
import type { Doc, Keyframe, Motion, Nest, TLEvent, Track } from '@/store/types'

/** Ячейка сетки ракурсов мультикамеры (только предпросмотр). */
export interface GridCell {
  i: number
  n: number
  active: boolean
  label: string
}
export type FlatEvent = TLEvent & { cell?: GridCell }

const MAX_DEPTH = 8
const cache = new WeakMap<Doc, Doc>()
const gridCache = new WeakMap<Doc, Doc>()

/** Развёрнутый документ (кэшируется по ссылке на исходный). grid — сетка ракурсов мультикамеры. */
export function flatDoc(doc: Doc, grid = false): Doc {
  const c = grid ? gridCache : cache
  let out = c.get(doc)
  if (!out) {
    out = expand(doc, doc.nests ?? {}, 0)
    if (grid) out = addGrid(out)
    c.set(doc, out)
  }
  return out
}

function expand(doc: Pick<Doc, 'tracks' | 'events'> & Partial<Doc>, nests: Record<string, Nest>, depth: number): Doc {
  const hasNest = doc.events.some((e) => e.nestId && nests[e.nestId])
  if (!hasNest) return { tracks: doc.tracks, events: doc.events, markers: doc.markers ?? [], regions: doc.regions ?? [], nests: doc.nests, buses: doc.buses }
  const tracks: Track[] = []
  const events: TLEvent[] = doc.events.filter((e) => !(e.nestId && nests[e.nestId]))
  for (const tr of doc.tracks) {
    for (const E of doc.events) {
      if (E.trackId !== tr.id || !E.nestId) continue
      const n = nests[E.nestId]
      if (!n) continue
      if (depth >= MAX_DEPTH) continue // защита от вложения самого в себя
      const inner = expand(n, nests, depth + 1)
      const m = mapNested(E, tr, inner)
      tracks.push(...m.tracks)
      events.push(...m.events)
    }
    tracks.push(tr)
  }
  return { tracks, events, markers: doc.markers ?? [], regions: doc.regions ?? [], nests: doc.nests, buses: doc.buses }
}

/** Сложить две трансформации (сначала внешняя, затем внутренняя): масштаб, поворот, сдвиг, обрезка и маска. */
export function composeMotion(outer: Motion, inner: Motion): Motion {
  if (isIdentity(outer)) return inner
  if (isIdentity(inner)) return outer
  const rad = (outer.rotation * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  const hasInnerCrop = (inner.cropL ?? 0) > 0 || (inner.cropT ?? 0) > 0 || (inner.cropR ?? 0) > 0 || (inner.cropB ?? 0) > 0
  const hasInnerMask = !!inner.mask && inner.mask !== 'none'
  const crop = hasInnerCrop ? inner : outer
  const mask = hasInnerMask ? inner : outer
  return {
    x: outer.x + outer.scale * (inner.x * cos - inner.y * sin),
    y: outer.y + outer.scale * (inner.x * sin + inner.y * cos),
    scale: outer.scale * inner.scale,
    rotation: outer.rotation + inner.rotation,
    ...(crop.cropL ? { cropL: crop.cropL } : {}),
    ...(crop.cropT ? { cropT: crop.cropT } : {}),
    ...(crop.cropR ? { cropR: crop.cropR } : {}),
    ...(crop.cropB ? { cropB: crop.cropB } : {}),
    ...(mask.mask && mask.mask !== 'none'
      ? {
          mask: mask.mask,
          maskX: mask.maskX,
          maskY: mask.maskY,
          maskW: mask.maskW,
          maskH: mask.maskH,
          maskFeather: mask.maskFeather,
          maskInvert: mask.maskInvert,
        }
      : {}),
  }
}

/** Объединить ключевые кадры Pan/Crop внешнего вложенного события и внутреннего клипа в локальном времени [0, len]. */
function composePanCrop(
  outerKeys: Keyframe[] | undefined,
  innerKeys: Keyframe[] | undefined,
  outerShift: number,
  cut: number,
  rate: number,
  len: number,
): Keyframe[] | undefined {
  const hasO = !!outerKeys?.length
  const hasI = !!innerKeys?.length
  if (!hasO && !hasI) return undefined
  if (hasO && !hasI) return outerKeys!.map((k) => ({ ...k, t: k.t + outerShift }))
  if (!hasO && hasI) return cut > 0 || rate !== 1 ? innerKeys!.map((k) => ({ ...k, t: k.t / rate - cut })) : innerKeys
  const raw: number[] = [0, len]
  for (const k of outerKeys!) {
    const u = k.t + outerShift
    if (u > 1e-5 && u < len - 1e-5) raw.push(u)
  }
  for (const k of innerKeys!) {
    const u = k.t / rate - cut
    if (u > 1e-5 && u < len - 1e-5) raw.push(u)
  }
  raw.sort((p, q) => p - q)
  const times: number[] = []
  for (const t of raw) if (!times.length || t - times[times.length - 1] > 1e-5) times.push(t)
  return times.map((u) => ({
    t: u,
    ...composeMotion(motionAt(outerKeys, u - outerShift), motionAt(innerKeys, (cut + u) * rate)),
  }))
}

/**
 * Содержимое вложенного таймлайна в окне события E: время сдвигается на E.start − E.offset, всё за краями
 * события обрезается, громкость/прозрачность, mute, эффекты, Pan/Crop и фейды события E применяются к содержимому.
 */
export function mapNested(E: TLEvent, tr: Track, inner: Pick<Doc, 'tracks' | 'events'>, ids = (id: string) => `${E.id}/${id}`) {
  const tracks: Track[] = inner.tracks.map((nt) => ({
    ...nt,
    id: ids(nt.id),
    mute: nt.mute || tr.mute,
    solo: false,
    level: nt.level * (nt.kind === tr.kind ? tr.level : 1),
    motion:
      nt.kind === 'video'
        ? tr.motion && nt.motion
          ? composeMotion(tr.motion, nt.motion)
          : (nt.motion ?? tr.motion)
        : nt.motion,
  }))
  const end = E.start + E.length
  // скорость вложенного клипа: время внутри идёт в R раз быстрее (R ≈ 0 — стоп-кадр)
  const R = Math.max(1e-6, rateOf(E))
  const events: TLEvent[] = []
  for (const ne of inner.events) {
    const vs = E.start + (ne.start - E.offset) / R
    const ve = vs + ne.length / R
    const a = Math.max(vs, E.start)
    const b = Math.min(ve, end)
    if (b - a <= 1e-6) continue
    const cut = a - vs
    const part = sliceEvent(ne, ne.start + cut * R, ne.start + (b - vs) * R)
    const ev: TLEvent = {
      ...part,
      id: ids(ne.id),
      trackId: ids(ne.trackId),
      start: a,
      length: b - a,
      speedEnv: part.speedEnv?.map((p) => ({ ...p, t: p.t / R })),
      ...(R !== 1 ? { rate: rateOf(ne) * R } : {}),
      level: ne.level * E.level,
      mute: ne.mute || E.mute,
      fx: ne.kind === 'video' ? [...part.fx, ...E.fx] : part.fx,
      groupId: null,
      fadeIn: Math.max(0, ne.fadeIn / R - cut),
      fadeOut: Math.max(0, ne.fadeOut / R - (ve - b)),
    }
    if (Math.abs(a - E.start) < 1e-6 && E.fadeIn > ev.fadeIn) {
      ev.fadeIn = E.fadeIn
      ev.fadeInType = E.fadeInType
      ev.fadeInCurve = E.fadeInCurve
    }
    if (Math.abs(b - end) < 1e-6 && E.fadeOut > ev.fadeOut) {
      ev.fadeOut = E.fadeOut
      ev.fadeOutType = E.fadeOutType
      ev.fadeOutCurve = E.fadeOutCurve
    }
    if (ne.kind === 'video' && (E.panCrop?.length || ne.panCrop?.length)) {
      ev.panCrop = composePanCrop(E.panCrop, ne.panCrop, E.start - a, cut, R, b - a)
    }
    events.push(ev)
  }
  return { tracks, events }
}

export const GRID_TRACK = '__multicam_grid__'

/** Сетка ракурсов: для каждого события мультикамеры — по виртуальному событию на ракурс поверх кадра. */
function addGrid(doc: Doc): Doc {
  const mc = doc.events.filter((e) => (e.takes?.length ?? 0) > 1 && e.kind === 'video')
  if (!mc.length) return doc
  const grid: Track = {
    id: GRID_TRACK,
    kind: 'video',
    name: 'Ракурсы',
    mute: false,
    solo: false,
    level: 1,
    pan: 0,
    color: '#000',
    height: 0,
  }
  const events: FlatEvent[] = []
  for (const e of mc) {
    const n = e.takes!.length
    e.takes!.forEach((tk, i) =>
      events.push({
        ...e,
        id: `${e.id}#${i}`,
        trackId: GRID_TRACK,
        mediaId: tk.mediaId,
        offset: tk.offset + (e.start - tk.start),
        takes: undefined,
        fx: [],
        panCrop: undefined,
        fadeIn: 0,
        fadeOut: 0,
        level: 1,
        mute: false,
        rate: 1,
        cell: { i, n, active: i === (e.takeIndex ?? 0), label: `${i + 1}  ${tk.name}` },
      }),
    )
  }
  return { ...doc, tracks: [grid, ...doc.tracks], events: [...doc.events, ...events] }
}

/** Прямоугольник ячейки i из n в кадре W×H. */
export function cellRect(i: number, n: number, W: number, H: number) {
  const cols = Math.ceil(Math.sqrt(n))
  const rows = Math.ceil(n / cols)
  const w = W / cols
  const h = H / rows
  return { x: (i % cols) * w, y: Math.floor(i / cols) * h, w, h, cols, rows }
}
