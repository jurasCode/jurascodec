// Развёртка проекта для воспроизведения и рендера: вложенные таймлайны раскрываются в обычные события
// на виртуальных дорожках, а в режиме мультикамеры добавляется сетка всех ракурсов.
// Таймлайн и правка работают с исходным документом; плеер, экспорт и сведение звука — с развёрнутым.

import { rateOf, sliceEvent, localForSource, speedAt, srcTime } from '@/lib/clipTime'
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

/** Внешние ссылки не могут образовывать цикл. Считаем реальный объём
 * развёртки до создания копий, включая многократное использование сцены. */
export function validateNests(doc:Pick<Doc,'nests'|'events'>, forbidden:string[]=[]){
  const active=new Set(forbidden)
  const sizes=new Map<string,number>()
  const size=(events:TLEvent[],depth:number):number=>{
    if(depth>128)throw new Error('В проекте более 128 уровней вложенных сцен')
    let total=events.length
    for(const e of events) if(e.nestId){
      const id=e.nestId
      if(active.has(id))throw new Error('Циклическая ссылка во вложенной сцене «'+(e.name||id)+'»')
      const child=doc.nests?.[id]
      if(!child || !Array.isArray(child.events))throw new Error('Не найдена вложенная сцена «'+(e.name||id)+'»')
      if(!sizes.has(id)){
        active.add(id)
        sizes.set(id,size(child.events,depth+1)+child.tracks.length)
        active.delete(id)
      }
      total+=sizes.get(id)!
      if(total>500000)throw new Error('После раскрытия сцен проект превышает 500 000 объектов')
    }
    return total
  }
  size(doc.events,0)
}
const cache = new WeakMap<Doc, Doc>()
const gridCache = new WeakMap<Doc, Doc>()

/** Развёрнутый документ (кэшируется по ссылке на исходный). grid — сетка ракурсов мультикамеры. */
export function flatDoc(doc: Doc, grid = false): Doc {
  const c = grid ? gridCache : cache
  let out = c.get(doc)
  if (!out) {
    validateNests(doc)
    out = expand(doc, doc.nests ?? {})
    if (grid) out = addGrid(out)
    c.set(doc, out)
  }
  return out
}

function expand(doc: Pick<Doc, 'tracks' | 'events'> & Partial<Doc>, nests: Record<string, Nest>): Doc {
  // Параметры FX дорожки привязаны к шкале проекта, у события — к началу клипа.
  // Вычисляем цепочку один раз для неизменённого документа и используем в обоих рендерах.
  const fxByTrack=new Map(doc.tracks.filter(t=>t.kind==='video'&&t.videoFx?.length).map(t=>[t.id,t.videoFx!]))
  if(fxByTrack.size || doc.events.some(e=>e.fx?.some(f=>f.bypass))){
    const tracks=doc.tracks.map(t=>t.videoFx?{...t,videoFx:undefined}:t)
    const events=doc.events.map(e=>{
      const list=fxByTrack.get(e.trackId)
      if(!list&&!e.fx?.some(f=>f.bypass))return e
      const fx=(e.fx??[]).filter(f=>!f.bypass)
      for(const f of list??[])if(!f.bypass)fx.push({
        ...f,id:'track:'+e.trackId+':'+f.id,keys:f.keys?.map(k=>({...k,t:k.t-e.start})),
      })
      return {...e,fx}
    })
    doc={...doc,tracks,events}
  }
  const hasNest = doc.events.some((e) => e.nestId && nests[e.nestId])
  if (!hasNest) return { tracks: doc.tracks, events: doc.events, markers: doc.markers ?? [], regions: doc.regions ?? [], nests: doc.nests, buses: doc.buses }
  const tracks: Track[] = []
  const events: TLEvent[] = doc.events.filter((e) => !(e.nestId && nests[e.nestId]))
  for (const tr of doc.tracks) {
    for (const E of doc.events) {
      if (E.trackId !== tr.id || !E.nestId) continue
      const n = nests[E.nestId]
      if (!n) continue
      const inner = expand(n,nests)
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
  const R = Math.max(1e-6, rateOf(E))
  const globalTime = (t:number) => E.start+localForSource(E,t)
  const mapped=<T extends {t:number}>(points:T[], fn:(t:number)=>number) =>
    points.map(p=>({...p,t:fn(p.t)})).sort((a,b)=>a.t-b.t)
  const solo = new Set(inner.tracks.filter((t) => t.solo).map((t) => t.kind))
  const tracks: Track[] = inner.tracks.map((nt) => ({
    ...nt,
    id: ids(nt.id),
    mute: nt.mute || tr.mute || (solo.has(nt.kind) && !nt.solo),
    solo: nt.kind === tr.kind && tr.solo,
    levelEnv: nt.levelEnv && mapped(nt.levelEnv,globalTime),
    panEnv: nt.panEnv && mapped(nt.panEnv,globalTime),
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
  const events: TLEvent[] = []
  for (const ne of inner.events) {
    const x = globalTime(ne.start)
    const y = globalTime(ne.start+ne.length)
    const a = Math.max(Math.min(x,y),E.start)
    const b = Math.min(Math.max(x,y),end)
    if(b-a<=1e-6)continue
    const inside=(t:number)=>srcTime(E,t-E.start)
    const left=Math.max(ne.start,Math.min(inside(a),inside(b)))
    const right=Math.min(ne.start+ne.length,Math.max(inside(a),inside(b)))
    const part=sliceEvent(ne,left,right)
    const innerTime=(local:number)=>globalTime(ne.start+local)-a
    const reverse=!!E.reverse
    const innerFadeEnd=globalTime(ne.start+ne.fadeIn)
    const innerFadeStart=globalTime(ne.start+ne.length-ne.fadeOut)
    const ev: TLEvent = {
      ...part,
      id: ids(ne.id),
      trackId: ids(ne.trackId),
      start: a,
      length: b - a,
      reverse:reverse?!ne.reverse:ne.reverse,
      speedEnv: nestedSpeed(E,ne,a,b,globalTime),
      ...(R !== 1 ? { rate: rateOf(ne) * R } : {}),
      level: ne.level * E.level,
      mute: ne.mute || E.mute,
      fx: ne.kind === 'video' ? [
        ...ne.fx.map(f=>f.keys?{...f,keys:mapped(f.keys,innerTime)}:f),
        ...E.fx.map((f) => f.keys ? { ...f, keys: f.keys.map((k) => ({ ...k, t: k.t + E.start - a })) } : f),
      ] : part.fx,
      groupId: ne.groupId ? ids(ne.groupId) : null,
      fadeIn: Math.max(0,Math.min(b-a,(reverse?innerFadeStart:innerFadeEnd)-a)),
      fadeOut: Math.max(0,Math.min(b-a,b-(reverse?innerFadeEnd:innerFadeStart))),
      ...(reverse?{
        fadeInCurve:ne.fadeOutCurve, fadeOutCurve:ne.fadeInCurve,fadeInType:ne.fadeOutType,fadeOutType:ne.fadeInType,
        manualFadeIn:ne.manualFadeOut,manualFadeOut:ne.manualFadeIn,
      }:{}),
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
      ev.panCrop = composePanCrop(E.panCrop, ne.panCrop && mapped(ne.panCrop,innerTime), E.start - a, 0, 1, b - a)
    }
    events.push(ev)
  }
  return { tracks, events }
}

/** Скорости при вложении перемножаются. Между ключами двух огибающих
 * произведение нелинейно. Уточняем только участки с заметной ошибкой. */
function nestedSpeed(outer:TLEvent,inner:TLEvent,a:number,b:number,globalTime:(t:number)=>number) {
  if(!outer.speedEnv?.length && !inner.speedEnv?.length)return undefined
  const at=(t:number)=>speedAt(outer,t-outer.start)*speedAt(inner,srcTime(outer,t-outer.start)-inner.start)
  const points=[a,b,...(outer.speedEnv??[]).map(k=>outer.start+k.t),...(inner.speedEnv??[]).map(k=>globalTime(inner.start+k.t))]
    .filter(t=>t>=a && t<=b).sort((a,b)=>a-b)
  const values=[{t:0,v:at(a)}]
  const add=(l:number,r:number,x:number,y:number,depth:number)=>{
    const mid=(l+r)/2
    const v=at(mid)
    if(depth<11 && Math.abs(v-(x+y)/2)*(r-l)*rateOf(outer)*rateOf(inner)>1e-7){
      add(l,mid,x,v,depth+1)
      add(mid,r,v,y,depth+1)
    }else values.push({t:r-a,v:y})
  }
  for(let i=1;i<points.length;i++){
    const l=points[i-1],r=points[i]
    if(r-l>1e-9)add(l,r,at(l),at(r),0)
  }
  return values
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
