import { memo, useEffect, useRef } from 'react'
import { formatRuler, formatTimecode } from '@/lib/time'
import { watchPointer } from '@/lib/pointer'
import { beginGesture, cancelGesture, endGesture, liveUpdate, q, setCursor, setTimeSel, useEditor } from '@/store/editor'
import type { Marker, Region } from '@/store/types'
import { MARKER_BAR_H, TIME_RULER_H, rulerHeight, rulerTicks } from './rulerMath'

interface Props {
  width: number
  pps: number
  viewLeft: number
  viewRight: number
  onMarkerBarDown: (e: React.PointerEvent) => void
  onRulerDown: (e: React.PointerEvent) => void
}
const get = useEditor.getState

function PlayHead({ pps }: { pps:number }) {
  const x = useEditor(s => Math.round(s.cursor * pps))
  return <div className="jc-head" style={{ left:x }} />
}

export const Ruler = memo(function Ruler({ width, pps, viewLeft, viewRight, onMarkerBarDown, onRulerDown }: Props) {
  const fps = useEditor(s => s.project.fps)
  const markers = useEditor(s => s.doc.markers)
  const regions = useEditor(s => s.doc.regions)
  const timeSel = useEditor(s => s.timeSel)
  const loop = useEditor(s => s.loop)
  const cache = useEditor(s => s.previewCache)
  const pending = useRef<(()=>void)|null>(null)
  useEffect(() => () => pending.current?.(), [])
  const height = rulerHeight({ regions })
  const choose = (item:Marker|Region) => {
    if ('time' in item) setCursor(item.time)
    else { setTimeSel(item.start,item.end); setCursor(item.start,{ keepSel:true }) }
  }
  const edit = (item:Marker|Region) => useEditor.setState({markerEdit:{kind:'time' in item ? 'marker':'region',id:item.id}})
  const drag = (down:React.PointerEvent, item:Marker|Region, side?:'start'|'end') => {
    down.stopPropagation()
    if (down.button !== 0 || get().gestureStart || pending.current) return
    const { doc } = get()
    const frame = 1/fps
    let moving = false
    beginGesture()
    pending.current = watchPointer(down,{
      move(pe) {
        if (get().gestureStart !== doc || (!moving && Math.abs(pe.clientX-down.clientX)<3)) return
        moving = true
        const dt = (pe.clientX-down.clientX)/pps
        if ('time' in item) {
          const time = Math.max(0,q(item.time+dt))
          liveUpdate(() => ({ ...doc, markers:doc.markers.map(m => m.id===item.id ? {...m,time}:m).sort((a,b)=>a.time-b.time) }))
          return
        }
        const start = side==='end' ? item.start : Math.max(0, Math.min(side ? item.end-frame : Infinity, q(item.start+dt)))
        const end = side==='start' ? item.end : side==='end' ? Math.max(start+frame,q(item.end+dt)) : item.end+(start-item.start)
        liveUpdate(() => ({ ...doc, regions:doc.regions.map(r => r.id===item.id ? {...r,start,end}:r) }))
      },
      end() {
        pending.current=null
        if (get().gestureStart !== doc) return
        endGesture('time' in item ? 'Перемещение маркера' : 'Изменение региона')
        if (!moving) choose(item)
      },
      cancel(){ pending.current=null; cancelGesture(doc) },
    })
  }
  const adjustSelection = (ev:React.PointerEvent, start:boolean) => {
    if (!timeSel || ev.button !== 0 || pending.current) return
    ev.stopPropagation()
    const fixed = start ? timeSel.end : timeSel.start
    const edge = start ? timeSel.start : timeSel.end
    const session = get().sessionId
    pending.current = watchPointer(ev,{
      move(pe){ if (get().sessionId===session) setTimeSel(fixed,edge+(pe.clientX-ev.clientX)/pps) },
      end(){pending.current=null},
      cancel(){ pending.current=null; if (get().sessionId===session) useEditor.setState({timeSel}) },
    })
  }
  const tc = (t:number) => formatTimecode(t,fps)
  return <div className="jc-ruler" style={{width,height}}>
    <div className="jc-flag-bar" onPointerDown={onMarkerBarDown} style={{height:MARKER_BAR_H}}>
      {markers.map((m,i)=>{
        const x = m.time*pps
        if (x < viewLeft-240 || x>viewRight+2) return null
        const distance = (markers[i+1]?.time ?? Infinity)*pps-x
        return <button key={m.id} data-marker={m.id} className="jc-marker"
          style={{left:x, maxWidth:Math.min(230,Math.max(14,distance-2)), '--flag':m.color ?? '#ffb165'} as React.CSSProperties}
          title={(m.label||'Маркер '+(i+1))+' · '+tc(m.time)+'\nПотяните для перемещения · Двойной щелчок для правки'}
          onPointerDown={ev=>drag(ev,m)} onDoubleClick={()=>edit(m)} onClick={ev=>{if(ev.detail===0)choose(m)}}>
          <b>{i+1}</b>{m.label && <span className="truncate">{m.label}</span>}
        </button>
      })}
    </div>
    {!!regions.length && <div className="jc-flag-bar" style={{ height:MARKER_BAR_H }} onPointerDown={onMarkerBarDown}>
      {regions.map((r,i)=>{
        const w = Math.max(3,(r.end-r.start)*pps)
        if(r.end*pps<viewLeft || r.start*pps>viewRight) return null
        return <button key={r.id} data-region={r.id} className="jc-region"
          style={{ left:r.start*pps,width:w,'--flag':r.color??'#58dbb1'} as React.CSSProperties}
          title={(r.label||'Регион '+(i+1))+' · '+tc(r.start)+' – '+tc(r.end)+'\nЩелчок для выделения · Двойной щелчок для правки'}
          onPointerDown={ev=>drag(ev,r)} onDoubleClick={()=>edit(r)} onClick={ev=>{if(ev.detail===0)choose(r)}}>
          <span className="truncate">{i+1} {r.label}</span>
          {w>22 && <><i data-edge="start" onPointerDown={ev=>drag(ev,r,'start')}/><i data-edge="end" onPointerDown={ev=>drag(ev,r,'end')}/></>}
        </button>
      })}
    </div>}
    <div className="jc-scale" style={{height:TIME_RULER_H}} onPointerDown={onRulerDown}>
      {timeSel && <div className="jc-selection" data-loop={loop||undefined} style={{ left:timeSel.start*pps, width:(timeSel.end-timeSel.start)*pps }}>
        <i data-edge="start" title="Начало выделения" onPointerDown={e=>adjustSelection(e,true)}/>
        <i data-edge="end" title="Конец выделения" onPointerDown={e=>adjustSelection(e,false)}/>
      </div>}
      {rulerTicks(viewLeft,viewRight,pps,fps).map(t =>
        <div key={t.index} className="jc-tick" data-major={t.major||undefined} style={{left:t.x,height:t.major?11:t.middle?8:4}}>
          {t.major && <span className="font-tc">{formatRuler(t.t,fps,t.withFrames)}</span>}
        </div>)}
      {cache && <div className="pointer-events-none absolute bottom-0 h-[3px] bg-emerald-400/20"
        style={{left:cache.start*pps,width:Math.max(1,(cache.target-cache.start)*pps)}}>
        <div className="h-full bg-emerald-400" style={{width:Math.max(1,(cache.end-cache.start)*pps)}}/>
      </div>}
      <PlayHead pps={pps} />
    </div>
  </div>
})

export const LaneGrid = memo(function LaneGrid({ pps,viewLeft,viewRight }:Pick<Props,'pps'|'viewLeft'|'viewRight'>){
  const fps = useEditor(s=>s.project.fps)
  return <div className="jc-lane-grid">{rulerTicks(viewLeft,viewRight,pps,fps).filter(t=>t.major).map(t=>
    <div key={t.index} className="absolute inset-y-0 w-px bg-white/[.06]" style={{left:t.x}}/>)}</div>
})
