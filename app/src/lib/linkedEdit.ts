import type { TLEvent } from '@/store/types'
import { extension, rateOf, sliceEvent, srcSpan } from './clipTime'
import { clamp } from './eventControls'

type Limit = (event:TLEvent) => number
type Groups = (ids:string[]) => string[]

const end = (e:TLEvent) => e.start + e.length
const aligned = (a:number,b:number) => Math.abs(a-b) < 1e-6

/** Единая допустимая дельта для всех дорожек. Смещение — в секундах
 * таймлайна, в исходнике направление зависит от реверса и скорости. */
export function slipEvents(events:TLEvent[], ids:Set<string>, delta:number, limit:Limit) {
  let lo = -Infinity, hi = Infinity
  for (const e of events) if (ids.has(e.id)) {
    const rate = rateOf(e)
    const head = Math.max(0, e.offset / rate)
    const tail = Math.max(0, (limit(e) - e.offset - srcSpan(e)) / rate)
    lo = Math.max(lo, e.reverse ? -head : -tail)
    hi = Math.min(hi, e.reverse ? tail : head)
  }
  const d = clamp(delta, lo, hi)
  return d === 0 ? events : events.map(e => ids.has(e.id)
    ? { ...e, offset: Math.max(0, e.offset + d * rateOf(e) * (e.reverse ? 1 : -1)) } : e)
}

export function stretchEvent(e:TLEvent, length:number):TLEvent {
  const scale = length / e.length
  const rescale = <T extends { t:number }>(p:T) => ({ ...p, t:p.t * scale })
  return {
    ...e, length, rate: rateOf(e) / scale,
    speedEnv:e.speedEnv?.map(rescale), panCrop:e.panCrop?.map(rescale),
    fx:e.fx.map(f => f.keys?.length ? { ...f, keys:f.keys.map(rescale) } : f),
    fadeIn:Math.min(length,e.fadeIn), fadeOut:Math.min(length,e.fadeOut),
  }
}

export function stretchEvents(events:TLEvent[], ids:Set<string>, delta:number, frame:number) {
  let lo = -Infinity, hi = Infinity
  for (const e of events) if (ids.has(e.id)) {
    const span = e.length * rateOf(e)
    lo = Math.max(lo, Math.min(0, Math.max(frame,span/16) - e.length))
    hi = Math.min(hi, Math.max(0, span/.1 - e.length))
  }
  const d = clamp(delta, lo, hi)
  return d === 0 ? events : events.map(e => ids.has(e.id) ? stretchEvent(e, e.length+d) : e)
}

export interface Edges {
  left:Set<string>
  right:Set<string>
  moving:Set<string>
}

export function cutEdges(events:TLEvent[], left:TLEvent, right:TLEvent, group:Groups):Edges {
  const l = new Set(group([left.id])), r = new Set(group([right.id]))
  return {
    left:new Set(events.filter(e => l.has(e.id) && aligned(end(e),end(left))).map(e => e.id)),
    right:new Set(events.filter(e => r.has(e.id) && aligned(e.start,right.start)).map(e => e.id)),
    moving:new Set(),
  }
}

export function slideEdges(events:TLEvent[], moving:Set<string>, group:Groups):Edges {
  const left = new Set<string>(), right = new Set<string>()
  const byId = new Map(events.map(e => [e.id,e]))
  for (const e of events) if (moving.has(e.id)) {
    for (const n of events) {
      if (moving.has(n.id) || e.trackId !== n.trackId) continue
      if (aligned(end(n),e.start)) {
        for (const id of group([n.id])) if (!moving.has(id) && aligned(end(byId.get(id)!),e.start)) left.add(id)
      }
      if (aligned(n.start,end(e))) {
        for (const id of group([n.id])) if (!moving.has(id) && aligned(byId.get(id)!.start,end(e))) right.add(id)
      }
    }
  }
  // Невыделенный клип между двумя связанными едет целиком.
  const inside = new Set(moving)
  for (const id of left) if (right.has(id)) { left.delete(id); right.delete(id); inside.add(id) }
  return { left,right,moving:inside }
}

export function moveEdges(events:TLEvent[], edges:Edges, delta:number, frame:number, limit:Limit) {
  let lo = -Infinity, hi = Infinity
  for (const e of events) {
    if (edges.moving.has(e.id)) lo = Math.max(lo, -e.start)
    if (edges.left.has(e.id)) {
      lo = Math.max(lo, Math.min(0,frame-e.length))
      hi = Math.min(hi, extension(e,'end',limit(e)))
    }
    if (edges.right.has(e.id)) {
      lo = Math.max(lo, -e.start, -extension(e,'start',limit(e)))
      hi = Math.min(hi, Math.max(0,e.length-frame))
    }
  }
  const d = clamp(delta, lo, hi)
  return d === 0 ? events : events.map(e => edges.moving.has(e.id) ? { ...e,start:e.start+d }
    : edges.left.has(e.id) ? sliceEvent(e, e.start, end(e)+d)
    : edges.right.has(e.id) ? sliceEvent(e,e.start+d,end(e)) : e)
}
