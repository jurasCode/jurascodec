import type { TLEvent } from '@/store/types'

// События хранятся в порядке создания. При перетаскивании порядок наложения
// должен соответствовать времени клипов, в том числе в нативном кодировщике.
const grouped = new WeakMap<TLEvent[], Map<string, TLEvent[]>>()
const empty: TLEvent[] = []

export function eventsByTrack(events: TLEvent[]) {
  let index = grouped.get(events)
  if (index) return index
  index = new Map<string, TLEvent[]>()
  for (const e of events) {
    const list = index.get(e.trackId)
    if (list) list.push(e)
    else index.set(e.trackId, [e])
  }
  for (const row of index.values()) row.sort((a,b) => a.start - b.start)
  grouped.set(events, index)
  return index
}

export function trackEvents(events: TLEvent[], trackId: string) {
  return eventsByTrack(events).get(trackId) ?? empty
}

// Массивы документа неизменяемы. Узел дерева хранит самое позднее окончание
// клипа в поддереве, поэтому длинный фон не вынуждает перебирать все склейки.
const ranges=new WeakMap<TLEvent[],{sorted:TLEvent[];end:Float64Array}>()

export function eventsIn(events:TLEvent[],from:number,to=from):TLEvent[] {
  if(events.length<48)return events.filter(e=>e.start<=to&&e.start+e.length>from)
  let index=ranges.get(events)
  if(!index){
    const sorted=events.slice().sort((a,b)=>a.start-b.start)
    const end=new Float64Array(sorted.length)
    function build(lo:number,hi:number):number{
      if(lo>=hi)return -Infinity
      const mid=(lo+hi)>>>1,e=sorted[mid]
      return end[mid]=Math.max(e.start+e.length,build(lo,mid),build(mid+1,hi))
    }
    build(0,sorted.length)
    ranges.set(events,index={sorted,end})
  }
  const {sorted,end}=index
  const out:TLEvent[]=[]
  function visit(lo:number,hi:number){
    if(lo>=hi||sorted[lo].start>to)return
    const mid=(lo+hi)>>>1
    if(end[mid]<=from)return
    visit(lo,mid)
    const e=sorted[mid]
    if(e.start>to)return
    if(e.start+e.length>from)out.push(e)
    visit(mid+1,hi)
  }
  visit(0,sorted.length)
  return out
}

// Независимые вычисления старта и конца стыка могут расходиться на долю наносекунды.
export const frameInstant=(t:number)=>t+1e-9
