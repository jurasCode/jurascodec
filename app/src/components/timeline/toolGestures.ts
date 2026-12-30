import { toast } from 'sonner'
import { upsertPoint } from '@/lib/automation'
import { clamp } from '@/lib/eventControls'
import { marqueeIds, shuffle } from '@/lib/editTools'
import { watchPointer } from '@/lib/pointer'
import { beginGesture, cancelGesture, endGesture, expandGroups, liveUpdate, q, selectEvents, setCursor, setEnvelope, splitAt, useEditor } from '@/store/editor'
import type { EnvPoint } from '@/store/types'

const get = useEditor.getState
export interface DragBox { left:number; top:number; width:number; height:number }

export function runTool(ev:React.PointerEvent, scroller:HTMLElement, trackIndex:number, id:string|undefined,
  pending:{current:null|(()=>void)}, drawBox:(box:DragBox|null)=>void) {
  const s=get()
  const tool = ev.button === 1 ? 'pan' : s.editTool
  if (pending.current || s.gestureStart) return true
  const area = ev.currentTarget as HTMLElement
  const rect = area.getBoundingClientRect()
  const x = ev.clientX-rect.left, y=ev.clientY-rect.top
  const p = s.pxPerSec
  const t = Math.max(0,x/p)
  const valid = () => get().sessionId===s.sessionId
  const watch = (move:(e:PointerEvent)=>void,end:(e:PointerEvent)=>void,cancel?:()=>void) => {
    ev.preventDefault()
    pending.current = watchPointer(ev,{
      move(e){ if(valid()) move(e) },
      end(e){ pending.current=null; drawBox(null); if(valid()) end(e) },
      cancel(){ pending.current=null; drawBox(null); if(valid()) cancel?.() },
    })
  }
  if(tool==='pan'){
    const left=scroller.scrollLeft, top=scroller.scrollTop
    watch(e=>{scroller.scrollLeft=left+ev.clientX-e.clientX;scroller.scrollTop=top+ev.clientY-e.clientY},()=>{},()=>{scroller.scrollLeft=left;scroller.scrollTop=top})
    return true
  }
  if(tool==='select'||tool==='zoom'){
    const add=ev.metaKey||ev.ctrlKey||ev.shiftKey
    const boxFor = (e:PointerEvent) => {
      const areaRect=area.getBoundingClientRect()
      const a=e.clientX-areaRect.left,b=e.clientY-areaRect.top
      return {left:Math.max(0,Math.min(x,a)), top:tool==='zoom'?0:Math.min(y,b),
        width:Math.abs(x-a), height:tool==='zoom'?areaRect.height:Math.abs(y-b)}
    }
    watch(e=>drawBox(boxFor(e)),e=>{
      const b=boxFor(e)
      if(tool==='zoom'){
        window.dispatchEvent(new CustomEvent('jc:zoom-selection',{detail:b.width>=5 ?
          {start:b.left/p,end:(b.left+b.width)/p} : {t, factor:ev.altKey?.5:2, offset:ev.clientX-scroller.getBoundingClientRect().left}}))
      } else {
        const ids = b.width<3 && b.height<3 ? id ? [id] : [] : marqueeIds(s.doc,b.left/p,(b.left+b.width)/p,b.top,b.top+b.height)
        selectEvents(expandGroups(ids),add?'add':'replace')
      }
    })
    return true
  }
  if(tool==='split'){
    setCursor(t)
    if(id) { selectEvents([id]); splitAt(get().cursor) }
    return true
  }
  if(tool==='shuffle' && id){
    const src=s.doc.events.find(e=>e.id===id)!
    selectEvents([id])
    beginGesture()
    watch(e=>{
      if(get().gestureStart!==s.doc)return
      const time=(e.clientX-area.getBoundingClientRect().left)/p
      const target=s.doc.events.find(o=>o.trackId===src.trackId && o.start<=time && o.start+o.length>time)
      if(target) liveUpdate(()=>shuffle(s.doc,src,target,!s.ignoreGrouping))
    },e=>{
      if(get().gestureStart!==s.doc)return
      if(get().doc===s.doc && Math.abs(e.clientX-ev.clientX)>6) toast.info('Укажите соседний клип без наложения')
      endGesture('Перестановка клипов')
    },()=>cancelGesture(s.doc))
    return true
  }
  if(tool==='envelope' && trackIndex>=0){
    const track=s.doc.tracks[trackIndex]
    const offset=s.doc.tracks.slice(0,trackIndex).reduce((a,t)=>a+t.height,0)
    const pan=ev.shiftKey && track.kind==='audio'
    const key=pan?'panEnv':'levelEnv'
    const initial:EnvPoint[]=track[key] ?? [{t:0,v:pan?0:1}]
    useEditor.setState({selectedTrackId:track.id,showEnvelopes:true})
    beginGesture()
    const apply=(e:Pick<PointerEvent,'clientX'|'clientY'>)=>{
      if(get().gestureStart!==s.doc)return
      const r=area.getBoundingClientRect()
      const v=clamp(1-(e.clientY-r.top-offset-5)/(track.height-10),0,1)
      setEnvelope(track.id,key,upsertPoint(initial,{t:Math.max(0,q((e.clientX-r.left)/p)),v:pan?2*v-1:v}))
    }
    apply(ev)
    watch(apply,()=>{ if(get().gestureStart===s.doc) endGesture('Точка огибающей') },()=>cancelGesture(s.doc))
    return true
  }
  return false
}
