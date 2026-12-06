// Развёртка проекта для воспроизведения и рендера: вложенные таймлайны раскрываются в обычные события
// на виртуальных дорожках, а в режиме мультикамеры добавляется сетка всех ракурсов.
// Таймлайн и правка работают с исходным документом; плеер, экспорт и сведение звука — с развёрнутым.

import type { Doc, Nest, TLEvent, Track } from '@/store/types'

/** Ячейка сетки ракурсов мультикамеры (только предпросмотр). */
export interface GridCell {
  i: number
  n: number
  active: boolean
  label: string
}
export type FlatEvent = TLEvent & { cell?: GridCell }

const rateOf = (e: { rate?: number }) => e.rate ?? 1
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
    motion: nt.kind === 'video' ? (nt.motion ?? tr.motion) : nt.motion,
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
    const ev: TLEvent = {
      ...ne,
      id: ids(ne.id),
      trackId: ids(ne.trackId),
      start: a,
      length: b - a,
      offset: ne.offset + cut * R * rateOf(ne),
      ...(R !== 1 ? { rate: rateOf(ne) * R } : {}),
      level: ne.level * E.level,
      mute: ne.mute || E.mute,
      fx: ne.kind === 'video' ? [...ne.fx, ...E.fx] : ne.fx,
      groupId: null,
      fadeIn: cut > 0 ? Math.max(0, ne.fadeIn - cut) : ne.fadeIn,
      fadeOut: b < ve ? Math.max(0, ne.fadeOut - (ve - b)) : ne.fadeOut,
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
    if (ne.kind === 'video' && E.panCrop?.length && !ne.panCrop?.length) ev.panCrop = E.panCrop.map((k) => ({ ...k, t: k.t + E.start - a }))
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
