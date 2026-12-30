import { invoke } from '@tauri-apps/api/core'
import { toast } from 'sonner'
import { localForSource, sliceEvent, srcSpan } from './clipTime'
import { commit, expandGroups, mediaById, q, ripple, uid, useEditor } from '@/store/editor'
import type { TLEvent } from '@/store/types'

const get=useEditor.getState

export function scenePoints(e:TLEvent,times:number[]) {
  const frame=1/get().project.fps
  const sorted=times.filter(Number.isFinite).map(t=>q(e.start+localForSource(e,t)))
    .filter(t=>t>=e.start+frame-1e-6 && t<=e.start+e.length-frame+1e-6).sort((a,b)=>a-b)
  return [...new Set(sorted)]
}

export function applyScenes(e:TLEvent, points:number[], mode:'split'|'markers') {
  if(!points.length || !get().doc.events.includes(e))return 0
  if(mode==='markers'){
    const markers=points.filter(t=>!get().doc.markers.some(m=>Math.abs(m.time-t)<1e-6))
      .map((time,i)=>({time,id:uid(),label:'Сцена '+(i+2)}))
    if(markers.length)commit('Маркеры сцен',d=>({...d,markers:[...d.markers,...markers].sort((a,b)=>a.time-b.time)}))
    return markers.length
  }
  const ids=new Set(expandGroups([e.id]))
  const groups=new Map<number,string>()
  const created:string[]=[]
  commit('Разрезание по сценам',d=>({...d,events:d.events.flatMap(x=>{
    if(!ids.has(x.id))return [x]
    const end=x.start+x.length
    const cuts=points.filter(t=>t>x.start+1e-6 && t<end-1e-6)
    if(!cuts.length)return [x]
    return [x.start,...cuts].map((a,i)=>{
      const part=sliceEvent(x,a,cuts[i]??end)
      if(i){
        part.id=uid()
        part.fadeIn=0
        part.manualFadeIn=false
        if(x.groupId) {
          if(!groups.has(a))groups.set(a,uid())
          part.groupId=groups.get(a)!
        }
      }
      if(i<cuts.length){part.fadeOut=0;part.manualFadeOut=false}
      created.push(part.id)
      return part
    })
  })}))
  useEditor.setState({selectedIds:created})
  return points.length
}

let searching=false
export async function detectScenes(mode:'split'|'markers', threshold=.34) {
  const s=get()
  const ids=new Set(expandGroups(s.selectedIds))
  const e=s.doc.events.find(e=>e.kind==='video' && ids.has(e.id) && mediaById(e.mediaId)?.kind==='video')
  const m=mediaById(e?.mediaId??null)
  if(!e || !m?.path || m.status!=='ready'){toast.info('Выберите видеоклип с доступным исходником');return}
  if(searching){toast.info('Поиск сцен уже выполняется');return}
  searching=true
  let cancelled=false
  const wait=toast.loading('Поиск смены плана · '+m.name,{action:{label:'Отменить',onClick:()=>{cancelled=true}}})
  try{
    const times=await invoke<number[]>('jc_scenes',{path:m.path,from:e.offset,dur:srcSpan(e),threshold})
    if(cancelled || s.sessionId!==get().sessionId)return
    if(!get().doc.events.includes(e)||mediaById(m.id)?.path!==m.path){toast.info('Клип изменился. Повторите поиск сцен.');return}
    const count=applyScenes(e,scenePoints(e,times),mode)
    toast.success(count?(mode==='split'?'Разрезов · ':'Маркеров · ')+count:'Новых границ сцен нет')
    return count
  }catch(err){ if(!cancelled)toast.error(String(err)) }
  finally{searching=false;toast.dismiss(wait)}
}

export function closeGapWithFade() {
  const s=get(), range=s.timeSel
  const ids=new Set(expandGroups(s.selectedIds))
  const frame=1/s.project.fps
  const targets=s.doc.events.filter(e=>ids.has(e.id))
  if(!range||!targets.length||targets.some(e=>range.start-e.start<frame-1e-6||e.start+e.length-range.end<frame-1e-6)){
    toast.info('Выделите фрагмент внутри выбранного клипа, оставив хотя бы кадр с обеих сторон')
    return false
  }
  const overlap=Math.min(5*frame,...targets.flatMap(e=>[range.start-e.start,e.start+e.length-range.end]))
  const shift=range.end-range.start+overlap
  const groupMap=new Map<string,string>()
  const affected=new Set<string>()
  const selected:string[]=[]
  commit('Вырезать с коротким наплывом',d=>{
    const events=d.events.flatMap(e=>{
      if(!ids.has(e.id))return [e]
      affected.add(e.trackId)
      const key=e.groupId??e.id
      if(!groupMap.has(key))groupMap.set(key,uid())
      const groupId=groupMap.get(key)!
      const left:TLEvent={...sliceEvent(e,e.start,range.start),groupId,fadeOut:overlap,manualFadeOut:false,fadeOutType:'fade',fadeOutCurve:'smooth'}
      const right:TLEvent={...sliceEvent(e,range.end,e.start+e.length),groupId,id:uid(),
        start:range.start-overlap,fadeIn:overlap,manualFadeIn:false,fadeInType:'fade',fadeInCurve:'smooth'}
      selected.push(left.id,right.id)
      return [left,right]
    })
    const doc={...d,events}
    return s.autoRipple?ripple(doc,s.rippleScope==='all'?'all':affected,range.end,-shift,s.rippleScope!=='tracks',new Set(selected)):doc
  })
  useEditor.setState({timeSel:null,cursor:range.start-overlap,selectedIds:selected})
  return true
}
